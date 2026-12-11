# Socket command handlers — behavioral specification

Implementation: the pane handlers under `packages/daemon/src/handlers/pane/` (`create.ts`,
`lifecycle.ts`, `input.ts`, `geometry.ts`, `sync.ts`, `list.ts`, with the shared reply and
resolution helpers plus `tailLines` in `support.ts`), the app handlers under
`packages/daemon/src/handlers/app/` (`events.ts`, `workspaces.ts`, `groups.ts`, `files.ts`,
`layout.ts`, `graft.ts`, `ping.ts`, with `ok`/`fail` in `context.ts` and the reply orderings in
`common.ts`), the name-or-id resolvers in `packages/core/src/resolve/` (`workspace.ts`,
`pane-target.ts`, `ids.ts`), the git helpers in `packages/daemon/src/git/` (`service.ts`,
`names.ts` for `worktreeErrorMessage`), and the reply handle in
`packages/daemon/src/control/reply.ts` (seam declared in `packages/daemon/src/seams.ts`).

This document specifies how the established wire commands are **handled** once parsed off the
socket. Wire framing/parsing (newline-delimited JSON, `"command"` key, the
`replyCommandAllowlist`) is specced in the socket-server doc; this doc picks up at the point
where the daemon holds a decoded message plus an optional reply handle.

Audience: anyone changing the daemon's command handlers or the `kelpi` CLI. The CLI, the hook
scripts and saved state depend on every reply key, error string, and resolution rule below, so
all of them are normative.

Plugin requests use the explicit `plugin` envelope described in the
[wire contract](wire-protocol.md#plugin-envelope-and-protocol-generation). The
[plugin service](../packages/daemon/src/plugins/service.ts) owns management, command/service
dispatch, view leases and event subscriptions; those actions are documented in the
[plugin guide](plugins.md). Registered before/after hooks run through the
[operation boundary](../packages/daemon/src/plugins/operations.ts) used by control and
WebSocket adapters. They preserve the existing command's validation and reply semantics.
The [roadmap](plugin-roadmap.md) records which service and UI replacements are implemented.

---

## 1. The reply handle contract

Every handler receives an optional **reply handle** (`reply`). It is non-null only for
commands in the reply allowlist; all other commands (and messages from pre-request/response
CLIs) get `null`.

```ts
interface ReplyHandle {                          // packages/daemon/src/seams.ts:14
  send(payload: object): void;   // writes ONE newline-terminated JSON line; no-op after close/disconnect
  close(): void;                 // ends the connection -> client sees EOF; idempotent
  readonly closed: boolean;      // true once closed or the peer disconnected
  onDisconnect(cb: () => void): void; // fires once when the client hangs up
  progress?(payload: object): void;   // #294, WS only: an interim frame to THIS requester
  readonly signal?: AbortSignal;      // #294, WS only: aborted by `workspace-create-cancel`
  uncancellable?(): void;             // #294, WS only: a later cancel answers cancelled:false
  readonly originClientID?: string;   // WS only: the session a later `agent-launch` frame goes to
}
```

`progress` and `signal` exist only on the WS sync socket's handle (`WsReplyHandle` in
`packages/daemon/src/ws/sync.ts`): `progress` sends a `command-progress` frame keyed by the
command's id to the connection that sent it (never a broadcast, never after the reply), and
`signal` is aborted by a `workspace-create-cancel` naming the create's `request_id` from the same
connection. The control socket's handle has neither, so a handler reports progress as
`reply?.progress?.(…)` and the CLI still gets exactly one line. Only the worktree
`workspace-create` uses them (§6.2 (a)). The plugin-hook wrapper (`boot/dispatch.ts`) forwards both.

The transport implementation is `createReplyHandle` in `packages/daemon/src/control/reply.ts:43`.
`onDisconnect` registers a callback the transport fires exactly once when the client
connection drops; registering on a handle that is already dead runs the callback
immediately. There is no `id`, `sendAndClose` or `error` member. Handlers do not call
`send`/`close` directly: the pane family uses `sendOK`/`sendError`
(`packages/daemon/src/handlers/pane/support.ts:46`) and the app family uses `ok`/`fail`
(`packages/daemon/src/handlers/app/context.ts:187`), each of which sends exactly one line and
then closes.

Rules:

- **Request/response mode** (every command except `web-console --follow`): call `send`
  exactly once, then `close`. One JSON line, then EOF.
- **Streaming mode**: call `send` repeatedly without `close`. The daemon holds the handle
  (e.g. in the web-console subscriber map) and writes newline-delimited JSON lines as events
  arrive. The stream ends when the *client* disconnects; the transport then fires the
  handle's `onDisconnect` callbacks so the daemon can release the held handle (see §11).
- **Legacy fire-and-forget** (`reply == null`): all guards and validations still run. On
  success the side effect is still performed; on failure the command is silently dropped
  (no error is deliverable). Old CLIs keep working against a new server this way.
- Success payloads always include `"ok": true`; failures are exactly
  `{"ok": false, "error": "<message>", ...optional extras}`. The CLI exits non-zero on
  `ok: false`.
- Dropping a handle on the floor is safe — the transport's EOF path closes orphaned FDs.

### Reply-before-effect ordering

Many handlers send the success reply **before** the side effect actually executes
(`pane-split`, `pane-create`, `pane-close`, `pane-send`, `pane-send-key`,
`pane-move-adjacent`, the non-worktree `workspace-create`, `workspace-delete`). The ack is
optimistic: new-entity UUIDs are minted up front and threaded into the effect so the acked
id is guaranteed to be the real one. Handlers whose reply describes the resulting state
(`pane-name`, `pane-resize`, `pane-font-size`, `pane-sync`, `pane-sync-exclude`, `workspace-label`) apply the
change first and reply from post-mutation state (`handlers/pane/lifecycle.ts:56`,
`geometry.ts:87`, `sync.ts:87`). Async handlers (`pane-capture`, `pane-clear`, `graft-*`,
worktree `workspace-create`, `running-list`) reply only after the async work resolves.

---

## 2. Name-or-id resolution semantics

There are **two different workspace resolvers** in the codebase with different matching
rules. This asymmetry is load-bearing for CLI compatibility. Both live in
`packages/core/src/resolve/workspace.ts` (`resolveWorkspaceStrict`, `resolveGroupStrict`,
`resolveWorkspaceLenient`, `resolveGroupMember`); the pane resolvers are in
`packages/core/src/resolve/pane-target.ts`.

### 2.1 `resolveWorkspace(nameOrID)` — the strict instance resolver

Used by: `pane list --workspace`, `pane sync --workspace`, `resolvePaneTarget`'s
`--workspace` scope, `pane split/create --workspace`, `workspace-move`, `workspace-delete`,
`workspace-profile`, `workspace-label`, `workspace-mute`, `workspace-rename`,
`workspace-icon`, `workspace-color`, `running-list --workspace`, `workspace-list --group` (via
`resolveGroup`).

```
resolveWorkspace(nameOrID):
  if nameOrID parses as UUID and a workspace with that id exists -> that workspace
  matches = workspaces where name == nameOrID   // CASE-SENSITIVE exact match
  if matches is empty and nameOrID starts with an emoji:
      matches = workspaces where name == nameOrID without that emoji   // the name as stored, §6.8
  if matches.length == 1 -> matches[0]
  else -> null                                   // both "not found" and "ambiguous"
```

- **UUID wins**: a valid UUID string that matches a workspace id always resolves, even if
  some workspace is *named* that UUID string.
- A UUID string that matches no workspace id falls through to the name match (so a
  workspace literally named a UUID is still reachable).
- **The name as typed comes first.** Only when it matches nothing is the token tried without
  its leading emoji (`liftLeadingIconEmoji`), which is the name `"🔥 auth"` is stored under
  (§6.8). So the name a workspace was created with still finds it, and a workspace whose stored
  name really is `🔥 auth` (one that predates the lift, or made with `keep_emoji`) is never
  shadowed by an `auth`.
- Ambiguous names (2+ workspaces with the same exact name) return `null`. Callers that
  want to distinguish "ambiguous" from "missing" must re-check themselves (`workspace-delete`,
  `workspace-rename`, `workspace-icon`, `workspace-color` and `running-list` do, through one
  shared helper, so their messages match; see §6.4).

### 2.2 `resolveGroup(nameOrID)` — identical contract for groups

Same algorithm over the group collection: UUID-wins, then case-sensitive exact unique name
(as typed, then without a leading emoji), `null` for missing/ambiguous.

### 2.3 Static `resolveWorkspace(target, state)` — the lenient resolver

Used **only** by `pane-move-to-workspace` and the graft scope resolver (`graft-start`/
`graft-stop` `--workspace`). Different rules:

```
staticResolveWorkspace(target):
  if target parses as UUID and workspace exists       -> that id
  first workspace whose name matches target
       case-INSENSITIVELY (locale-aware compare)      -> that id   // FIRST match, no ambiguity guard
  the same, for target without its leading emoji      -> that id   // the name as stored, §6.8
  first workspace whose slug == target                -> that id
  else -> null
```

Note: case-insensitive, first-match (state order) on collision, and it also accepts the
workspace **slug** (`makeSlug`: lowercased name, non-alphanumeric runs → `-`, trimmed,
suffixed with the first 8 hex chars of the id, e.g. `my-project-a1b2c3d4`).

### 2.4 `resolvePaneTarget(paneID, target, workspaceFilter)` — the pane resolver

The shared resolver behind `pane close`, `send`, `send-key`, `capture`, `name`, `resize`,
`move-adjacent` (moved pane), `sync exclude/include`, and the `--target` branches of
`split`/`create`. Inputs:

- `paneID`: the caller's own pane UUID, forwarded from `KELPI_PANE_ID` (may be absent).
- `target` — the `--target <name-or-uuid>` value (may be absent).
- `workspaceFilter` — the `--workspace <name-or-id>` value (may be absent).

Returns either `{ paneID, workspace }` or an error string suitable for
`{ok:false,error:...}`. Full algorithm:

```
resolvePaneTarget(paneID, target, workspaceFilter):
  // 1. Resolve the explicit workspace scope up front.
  scopedWorkspace = null
  if workspaceFilter != null:
    scopedWorkspace = resolveWorkspace(workspaceFilter)          // strict resolver, §2.1
    if scopedWorkspace == null:
      return error("workspace not found: {workspaceFilter}")

  // 2. Resolve the pane. `target` takes precedence over `paneID`.
  if target != null:
    if target parses as UUID:
      if scopedWorkspace != null:
        if scopedWorkspace has no pane with that id:
          return error("no pane with UUID '{target}' in workspace '{scopedWorkspace.name}'")
      else:
        if no workspace has a pane with that id:
          return error("no pane with UUID '{target}'")
      resolvedID = target
    else:                                                        // label lookup
      if scopedWorkspace != null:
        candidates = scopedWorkspace.panes where label == target // case-sensitive exact
        originName = null
      else if paneID != null and some workspace's panes contain paneID:
        origin     = that workspace                              // the caller's own workspace
        candidates = origin.panes where label == target
        originName = origin.name
      else if paneID != null:                                    // stale KELPI_PANE_ID
        return error("origin pane '{paneID}' no longer exists; pass --workspace <name-or-id> to address a pane in another workspace")
      else:
        return error("label '{target}' requires --workspace <name-or-id> when called from outside a Kelpi pane")

      switch candidates.length:
        0 -> return error("no pane with label '{target}'" + scopeSuffix)
             // scopeSuffix:
             //   scoped:  " in workspace '{scopedWorkspace.name}'"
             //   origin:  " in workspace '{originName}' (use --workspace <name-or-id> to address another workspace)"
             //   neither: ""   (unreachable given the guards above)
        1 -> resolvedID = candidates[0].id
        n -> return error("label '{target}' is ambiguous ({n} matches); pass --workspace <name-or-id> to disambiguate")

  else if paneID != null:                                        // no --target: act on the caller pane
    if no workspace's panes contain paneID:
      return error("no pane with UUID '{paneID}'")
    resolvedID = paneID
  else:
    return error("missing pane_id and target")                   // defensive; wire decoder rejects this

  // 3. Locate the containing workspace and enforce the scope.
  workspace = the workspace whose panes contain resolvedID
  if none: return error("pane not found: {resolvedID}")
  if scopedWorkspace != null and workspace.id != scopedWorkspace.id:
    return error("pane '{resolvedID}' is not in workspace '{scopedWorkspace.name}'")

  return found(resolvedID, workspace)
```

Key invariants:

- **UUID targets are global**; label targets require a scope (explicit `--workspace` or
  implicit caller workspace). There is deliberately **no global label fallback** — a bare
  label with neither scope is refused, never guessed.
- Label matching is **case-sensitive exact**.
- Only **visible** panes are searched (a workspace's `panes` collection / layout). Parked
  panes (shells parked by `kelpi open --here`) are *not* user-addressable through this
  resolver.
- A UUID `--target` combined with `--workspace` must be a member of that workspace (two
  different error strings depending on which check fails, see algorithm).

### 2.5 `resolvePaneInWorkspace(workspace, ref)` — anchor resolver

Used only for the `pane-move-adjacent` **anchor**, which must share the moved pane's
workspace:

```
resolvePaneInWorkspace(ws, ref):
  if ref parses as UUID: return ws.panes has ref ? ref : null
  matches = ws.panes where label == ref
  return matches.length == 1 ? matches[0].id : null
```

### 2.6 `resolveGroupMember(token, members)` — group-reorder token resolver

```
resolveGroupMember(token, members /* ordered UUIDs of live group members */):
  if token parses as UUID and members contains it -> token
  matches = members whose workspace.name == token    // case-sensitive
  return matches.length == 1 ? matches[0] : null
```

### 2.7 `workspaceContainingPane(paneID)` — lifecycle-routing lookup

Searches **both** the visible `panes` and the `parkedPanes` lane. Used by the agent
lifecycle handlers (so events on parked shells aren't dropped), by `pane-sync`'s implicit
workspace scope, and by the graft pane-scope path. Contrast with the user-command
resolvers above, which search `panes` only.

---

## 3. Agent lifecycle handlers (fire-and-forget)

These have no reply handle. All of them route via `workspaceContainingPane` (parked panes
included) and silently drop the event when no workspace owns the pane. The handlers are in
`packages/daemon/src/handlers/app/events.ts`; the per-pane status machine they feed is
`packages/core/src/agent/machine.ts`.

Each line the store applies also publishes one `agent.event` to plugin backends and views, after
the state change and whether or not a notification is broadcast (agent-lifecycle.md §7.7).
`resume` (§3.8) is the exception and publishes none.

Every one of them applies its event through `dispatchAgentEvent`
(`packages/daemon/src/handlers/app/agent-turns.ts:60-73`) with the pane's transient turn memory
(agent-lifecycle.md §5.11): it previews the transition, dispatches the same one with the same
memory, and keeps the memory it left. The memory never reaches the pane record or a client.
After a `notification` broadcast that a window can show (not a muted one) about a pane the event
left `waitingForInput`, the handler records that a banner went out for the pane
(`events.ts:85-90`).

Pane status values: `"idle" | "running" | "waitingForInput"`.

### 3.1 `start` → agentStarted(paneID, agent)

- `agent` is `"claude"` or `"codex"` (absent/unknown wire value ⇒ `claude`,
  case-insensitive mapping).
- If the pane's status is already `running`, reset it to `idle` first — a start while
  running means the previous stop was missed (user interrupted the agent), and the status
  lifecycle must stay clean.
- Then: forward the start to the owning workspace's agent-status logic (sets status
  `running`, records `agentKind`, starts the running timer) and refresh external
  indicators (menu bar / dock badge).

### 3.2 `stop` → agentStopped(paneID, backgroundTaskCount)

`backgroundTaskCount` defaults to 0 when the wire field is absent.

```
isFocused        = <does a visible client whose window has focus show this pane focused
                    in its active workspace?>   // deps.isPaneFocused, boot/compose.ts:1780
isAppActive      = <is any attached client window visible?>   // deps.isAppActive, boot/compose.ts:1779
hasBackgroundWork = backgroundTaskCount > 0
shouldNotify     = (!isFocused || !isAppActive) && !hasBackgroundWork
shouldBounce     = !isAppActive && !hasBackgroundWork
title            = pane.title ?? ws.name
```

Effects, in order:
1. Forward the stop (with the count) to the workspace — with `count > 0` the pane **stays
   `running`** instead of flipping to `waitingForInput` (issues #215/#220); with 0 it goes
   `waitingForInput`.
2. Refresh external indicators.
3. If `shouldNotify`: post a desktop notification `title` / body
   `"Agent is waiting for input"` tagged with `paneID` + `workspaceID` (clicking it focuses
   the pane). The daemon broadcasts it as a `notification` event to the attached clients,
   which display it (`events.ts:77`).
4. If `shouldBounce`: request user attention by broadcasting an `attention-request` event
   to the attached clients (the Electron shell bounces the dock) (`events.ts:89`).

The suppression while background work is in flight kills the notification churn from the
repeat Stops Claude fires as each background shell/subagent completes.

A valid `transcript_path` is recorded on the pane as `agentTranscriptPath` (phase 2 Chat,
agent-lifecycle.md §1.5): the line's §4.2 dual-fire binds its `session_id`, and the path is then
checked against that session and agent and kept only if it passes; one that fails is logged once
and changes nothing. A line with a path and no `session_id` keeps nothing. Clients see only the
pane's `transcript` (the agent), never the path.

In a **muted** workspace (§6.7) steps 3 and 4 still broadcast, but each event carries
`muted: true`, and the sync hub hands it to plugin observers only: no `notification` or
`attention-request` message reaches a client (agent-lifecycle.md §7.6). The same holds for §3.3 and §3.4. The pane status in step 1 is
unaffected.

### 3.3 `error` → agentError(paneID, message)

Forward to the workspace (status handling), refresh indicators, and **always** post a
desktop notification with title `"Agent Error"` and body = the wire `message` (no
focus/app-active gating).

### 3.4 `notification` → notification(paneID, title, body, backgroundTaskCount)

Deliberately routed **through the agentStopped path** so the same background-aware status
rule applies (a Notification arriving mid-background-work keeps the pane `running`):

1. Forward `agentStopped(paneID, backgroundTaskCount)` to the workspace.
2. Refresh external indicators.
3. If `!isFocused || !isAppActive`: post the notification with the **wire-provided**
   `title`/`body`. Unlike the synthetic stop-path notification this one is *not* suppressed
   by background work — it may be an actionable permission prompt.

The handler also passes the line's `notification_type` and its own `session_id`
(`events.ts:138-153`; wire-protocol.md §6.1), which change two things (agent-lifecycle.md §5.3):

- `idle_prompt` on a pane that is not `running` (#472) skips steps 1 and 2 entirely, and
  step 3 is reached only when the pane is `waitingForInput` and no banner went out for it since
  it last ran.
- A type that waits on nobody (`auth_success`, `quota_auto_resume_fired`,
  `plugin_notification`, ...; agent-lifecycle.md §5.3) also skips steps 1 and 2 and keeps step 3.
- `permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, or no type arms a resume
  (§3.8) for that session. A Codex line's `prompt_key` also opens that prompt.

A valid `transcript_path` is recorded on the pane as `agentTranscriptPath`, exactly as on `stop`
(§3.2): checked against the session the line's dual-fire binds.

### 3.5 `session-start` → sessionStarted(paneID, sessionID, agent)

Forward to the workspace (binds `agentSessionID`, updates `agentKind`) and refresh
external indicators.

The wire message also carries an optional non-empty `profile` (the `KELPI_PROFILE` the hook
saw in the agent's own environment; `packages/protocol/src/wire/decode.ts:175`). The handler
forwards it (`events.ts:126`) and the pane records it as `agentProfileName`; an event without
one (an older CLI) keeps the last-known value (`packages/core/src/agent/machine.ts:139`). A
later resume spawn reads it back so the pane gets the environment the session actually ran
in (`handlers/pane/support.ts:151`).

A valid `transcript_path` is recorded on the pane as `agentTranscriptPath` (phase 2 Chat,
agent-lifecycle.md §1.5): after the session is bound, the path is checked against this
`session_id` and `agent` under the pane's profile (`transcripts/validate.ts`: named for the
session, inside the profile's `projects` or Codex `sessions` folder with symlinks resolved, a
regular file whose first record is the agent's) and kept only if it passes. It replaces the path
of an earlier session, which binding a new `session_id` already dropped. A path that fails is
logged once and changes nothing; one with no file yet is waited for. Without a path (an older
CLI, Codex before its rollout exists) the daemon looks the session's file up by id. Clients see
only the pane's `transcript` (the agent, or null), never the path.

### 3.6 `session-end` → sessionEnded(paneID, sessionID)

Forward to the workspace (clears the pane's tracked session id **only when it still equals
the ending `sessionID`**, issue #178) and then **persist state** — the cleared id must
survive the next launch or a restart would `--resume` a dead session. A matching end also
clears `agentProfileName` together with the id, so a later resume can never spawn under a
stale profile (`machine.ts:164`), and `agentTranscriptPath` with it: the reducer drops the path
whenever the id or agent changes (`store/reducers/agent.ts`).

### 3.7 `permission-request` → the `kelpi.agent.permissions` provider (request/response)

The one agent hook verb with a reply (#388, wire-protocol.md §6.1.1), in
`packages/daemon/src/handlers/app/permissions.ts`. It changes no pane state.

1. A pane whose agent events are muted (#372, as in §3) replies
   `{"ok":true,"behavior":"abstain"}` without asking any provider.
2. Resolve the pane with the same parked-inclusive lookup as §3. No owning workspace:
   `{"ok":false,"error":"unknown pane"}`.
2a. #483: open the prompt in the pane's turn memory, keyed `agentPromptKey(agent_id, tool_name,
   tool_input)` (agent-lifecycle.md §5.11), before the provider is asked. A delivered `allow` or
   `deny` closes it again after the reply (no prompt is shown); an abstain, or a decision the CLI
   was no longer there for, leaves it open for the tool's `resume` to answer. Beside it, what the
   prompt asks in one bounded sentence ("Claude wants to run npm test", `push/words.ts`
   `promptAsk`), for the phone push of the `permission_prompt` notification that follows
   (agent-lifecycle.md §7.8); it goes when the prompt closes, and the tool input itself is not
   kept.
3. Build the `decide` args from the request (`toolName`, `toolInput`, and `mcpServer`, `cwd`,
   `permissionMode` when present) and the pane (`paneID`, `workspaceID`, `agent` = the pane's
   agent kind, default `claude`). `sessionID` is the line's own `session_id` when it carried
   one (its dual-fire binds the pane only after this handler ran), else the pane's bound
   session id, when there is one.
4. Call `deps.decidePermission(args, signal)`. Boot implements it (`boot/compose.ts`) by
   naming the service's active provider (the user's selection, else
   `kelpi.agent.permissions.bundled`) and calling the plugin service with it explicitly, with
   the pane and workspace as the invocation context.
5. Wait at most 2000 ms (`PERMISSION_DEADLINE_MS`). On time with a valid result, reply
   `{"ok":true,"behavior",…,"provider"}`; `message` rides along only on `deny`. A timeout
   (which also aborts `signal`), a thrown error or a malformed result replies `abstain` with
   the same `provider`, after one `WARNING: permission-request: provider <id> …` log line.
6. Log the decision: `permission-request: pane <id> tool <name>: <behavior> (provider <id>)`.
   The tool input is never logged.
7. Publish one `agent.event` of type `permission-request` through `deps.emitAgentEvent`
   (agent-lifecycle.md §7.7), unless the pane's agent events are muted by then or the pane is
   gone. Steps 1 and 2 publish none.

### 3.8 `resume` → agentResumed(paneID, sessionID) (#483)

Fire-and-forget, from Claude Code's `PostToolUse` / `PostToolUseFailure` and Codex's
`PostToolUse` (agent-lifecycle.md §2.1, §2.2). `events.ts:154-164`:

1. Publish any `agent.event` an earlier line left held, as every other verb does first.
2. Apply `agentResumed(paneID, session_id, prompt_key)` like the other verbs, with the same
   early returns (muted for restart, unknown or unowned pane). It answers the open prompt with the
   exact `prompt_key`, else, only for AskUserQuestion and ExitPlanMode (whose input Claude changes
   between prompt and result), the oldest open prompt of the line's `agent_id` and `tool_name`;
   a line that answers neither (another agent's tool, a parallel call of any tool, an input
   another hook rewrote) is ignored entirely. The answered prompt closes, with that agent's older open
   prompts, and the machine then sets the pane `running`, keeping `agentStartedAt` and
   `backgroundTaskCount`, only when no prompt is left open, a permission or elicitation
   notification armed it for that session, and it is not running already; otherwise no status
   changes and nothing is persisted (agent-lifecycle.md §5.11).
3. No notification, no attention request, no `agent.event` and no dual-fire (the decoder
   excludes `resume` from it, wire-protocol.md §3.1).

The WS-only `set-pane-status` (§5.7 of agent-lifecycle.md) applies its override through the same
turn memory and so disarms a pending resume (`packages/daemon/src/ws/sync.ts:919-945`);
`clear-pane-status`, the focus dwell, leaves it armed. Boot hands both the same `AgentTurns`
(`packages/daemon/src/boot/compose.ts:1274-1287`). A daemon older than the verb drops it as an
unknown command.

---

## 4. Pane command handlers

### 4.1 `pane-split` → handlePaneSplit

Inputs: `paneID?` (KELPI_PANE_ID), `direction?` (`horizontal`/`vertical`; default
horizontal), `path?` (`--path`), `name?` (`--name`, the label), `target?`, `workspaceFilter?`,
`focus` (bool, default false: issue #295). Implemented in
`packages/daemon/src/handlers/pane/create.ts`.

**Background by default (issue #295).** Without `focus: true` the split is a background
create: the new pane joins the layout beside `source`, and the workspace's `focusedPaneID`,
its `focusHistory` and the active workspace are untouched. No `focus-pane` is dispatched at
all, not even on the source, so an agent in one pane spawning workers cannot pull the
keyboard out of the pane the user is typing in. The window's own gestures (⌘D, the split
menu items, the inspector) and `kelpi pane split --focus` send `focus: true`, which keeps the
pre-#295 behaviour below.

**In the source's own tab (workspace-feature.md §12.3).** A source in a background tab of its
workspace is split there: the store runs the split with that tab borrowed onto the screen and
puts the user's tab back, so an agent in a background tab adds its pane to its own tab without
moving anyone. Only `focus: true` leaves that tab on screen.

**`agent-pane-placement = new-tab` (workspace-feature.md §12.6).** A background split then
splits nothing: the new pane (same acked id, label and directory) is the first pane of a new
background tab, unvisited, inserted just after the source's tab, or at the end under
`new-tab-position = end` (`dispatchInNewTab`, `handlers/pane/create.ts`). The setting is read
per command; under `own-tab` (the default), and for every `focus: true` split, step 4 below
splits as it always has.

Routing precedence (identical for `pane-create`):

```
if target == null and workspaceFilter != null:
  // --workspace alone selects the DESTINATION workspace outright,
  // beating the caller's forwarded KELPI_PANE_ID.
  ws = resolveWorkspace(workspaceFilter)
       or error("workspace not found: {workspaceFilter}")
  source = ws.focusedPaneID ?? (first pane of ws's tab on screen)
       or error("workspace '{ws.name}' has no pane to split — use `kelpi pane create --workspace {workspaceFilter}`")
else if target != null or paneID != null:
  (source, ws) = resolvePaneTarget(paneID, target, workspaceFilter)   // errors pass through
else:
  error("pane split requires --target or --workspace when called from outside a Kelpi pane")
```

Then (defensive re-lookup): if the workspace vanished, `error("workspace not found")`.

Side effects & reply:
0. **Without `path`, ask where the source's shell is first.** A split inherits its source's
   directory, and the stored `workingDirectory` only moves on OSC 7, which a shell without an
   integration never sends. So the handler asks the OS for the source shell's cwd
   (`liveWorkingDirectory`, `packages/daemon/src/pty/process-cwd.ts`: `/proc/<pid>/cwd` on
   Linux, `lsof -a -p <pid> -d cwd -Fn` on macOS, at most 1 s). The stored directory is kept
   when it resolves to the same place (it is the logical path), and when the source is not a
   shell pane, has no live process, or the OS does not answer. After the wait the message is
   routed again: a source or workspace gone in the meantime replies with that error, and a
   source that changed inherits its own stored directory. Steps 1 to 4 then run back to back.
   With `path`, nothing is asked and nothing waits.
1. Mint `newID` (fresh UUID) up front.
2. Only when `focus` is true: set focus to the resolved source pane, so the focus history
   reads source then new pane and closing the new pane hands focus back to where it came
   from. A background split skips this step.
3. **Reply** (before the pane exists, but in the same tick as the dispatch below):

```json
{"ok": true, "pane_id": "<newID>", "workspace_id": "<ws uuid>", "workspace_name": "dev", "label": "worker-1"}
```

`label` is included only when `name` is non-null and non-empty.

4. Dispatch the split of `source`: with `path` → split-at-path with the new pane's cwd set to
   `path` (and `sourcePaneID = source`, so it no longer depends on the focused pane);
   without → a plain split inheriting `source`'s cwd (step 0's answer when there was one).
   Both carry `direction ?? horizontal`,
   `label = name`, `focus`, and the pre-minted `newID` so the created pane really gets the
   acked id. The reducer focuses the new pane only when `focus` is true. A background split
   under `agent-pane-placement = new-tab` dispatches `create-tab` instead (above), its pane's
   cwd `path`, else step 0's answer, else `source`'s stored directory.

### 4.2 `pane-create` → handlePaneCreate

Same inputs minus `direction` (so `focus` too, with the same background default). Same
three-way routing as `pane-split`, except the
`--workspace`-alone branch does **not** require the workspace to have a pane
(`source = ws.focusedPaneID ?? (first pane of the tab on screen)`, possibly null), and the
outside-caller error string is
`"pane create requires --target or --workspace when called from outside a Kelpi pane"`.

After the defensive workspace check, and after §4.1's step 0 when the create will split a
source without `path` (an empty workspace asks nothing):

1. Mint `newID`; **reply** with the same payload shape as `pane-split`.
2. `source = resolvedSource ?? ws.focusedPaneID ?? (first pane of the tab on screen)`.
3. If `source == null` (**empty workspace**): dispatch create-first-pane carrying `newID`,
   `label = name`, `workingDirectory = path` — this is the route a split-only handler
   cannot serve, and the acked pane must actually get the label/path. The first pane of a
   workspace takes its focus whatever `focus` says: there is no focused pane to keep.
4. Otherwise (populated workspace): focus `source` only when `focus` is true; with `path` →
   split-at-path of `source` (default horizontal) with `label`/`newID`; without → plain
   horizontal split of `source` with `label`/`newID`, in step 0's directory when there was
   one. Background as in §4.1, the source's own tab and `agent-pane-placement` included.

### 4.3 `pane-close` → handlePaneClose

Resolve via `resolvePaneTarget`. On error: `{ok:false,error}`. On success:

```json
{"ok": true, "pane_id": "<uuid>", "workspace_id": "<uuid>", "workspace_name": "dev", "label": "worker-1"}
```

(`label` only when the pane has one.) Then dispatch the workspace's close-pane action
(which handles layout removal, focus fallback, surface teardown, persistence). Legacy
`reply == null`: still dispatch the close on success.

### 4.4 `pane-name` → handlePaneName

Resolve via `resolvePaneTarget` (works with no `--target` = rename the caller pane).
`newLabel = name == "" ? null : name`: an empty string **clears** the label. Note the wire
decoder rejects `pane-name` without a non-empty `name`
(`pane-name requires a non-empty name`, `packages/protocol/src/wire/decode.ts:219`;
wire-protocol.md §6), so over the socket a label can only be replaced, never cleared; the
clear branch is kept for in-process callers (`handlers/pane/lifecycle.ts:52`). Dispatches the
label change synchronously, replies:

```json
{"ok": true, "pane_id": "<uuid>", "workspace_id": "<uuid>", "workspace_name": "dev", "label": "new-name"}
```

(`label` omitted when cleared.) Then persist state.

### 4.5 `pane-send` → handlePaneSend

Inputs: `paneID?`, `target` (required by the wire), `text`, `workspaceFilter?`, `bare`,
`ifRevision?`. Resolve via `resolvePaneTarget`. Then the revision guard (#390,
`checkRevision`, `input.ts:99`): when `ifRevision` is present and differs from the pane's
current screen revision (`term.revision`, 0 for a pane with no terminal state), answer
`{"ok":false,"error":"screen changed","code":"SCREEN_CHANGED","revision":<current>}` and write
nothing (`input.ts:37-41`). The check, the ack and the write run in one synchronous turn, with
no await between them. Success reply (sent **before** the PTY write):

```json
{"ok": true, "pane_id": "<uuid>", "workspace_id": "<uuid>", "workspace_name": "dev", "bare": false, "label": "worker-1"}
```

When `ifRevision` was given and matched, the ack also carries `"revision": <matched value>`
(before `label`), which tells a caller a daemon that checked from one that ignored the field.
Without `ifRevision` the ack is exactly as above.

Then write to the pane's PTY through the paste pipeline (`sendText` in
`packages/daemon/src/pty/input.ts:136`; terminal-surface.md §9.1). Both bare and non-bare
text go through `encodePasteText` (`pty/input.ts:97`): embedded `ESC[200~`/`ESC[201~`
markers are removed, `\r\n`/`\n` become `\r`, remaining C0 controls and DEL are dropped (TAB
and CR survive), and the result is wrapped in `ESC[200~ ... ESC[201~` only when the pane's
live VT has bracketed paste on. The text is therefore never written verbatim: a `--bare`
payload containing an escape sequence is silently filtered.
- `bare == true`: write the filtered text alone (no trailing Enter).
- `bare == false`: write the filtered text, then `\r` as a second, separate write outside the
  envelope, so the receiver runs it as a command (a TUI sees a real submit).

The write goes through `writeDirect`, so it is never mirrored to sync-group siblings.
The same write helper is reused by the web-pane element picker (which defaults to bare).

### 4.6 `pane-send-key` → handlePaneSendKey

Inputs: `paneID?`, `target`, `key`, `workspaceFilter?`, `ifRevision?`.

**Key validation runs before target resolution** so an unknown key never resolves (or
touches) a pane. `normalizedKey = key.toLowerCase()`; the allowlist (order matters for the
error string):

```
enter, return, tab, escape, esc, space, backspace, up, down, left, right, ctrl-c, shift-tab, pageup, pagedown
```

Unknown → `{ok:false,error:"unknown key '<key>' (valid: enter, return, tab, escape, esc, space, backspace, up, down, left, right, ctrl-c, shift-tab, pageup, pagedown)"}`.

Then resolve via `resolvePaneTarget`, then the same revision guard as §4.5 (after key
validation and resolution, before the ack and the key; `input.ts:72-76`: a stale `ifRevision`
answers `SCREEN_CHANGED` and sends nothing). Success reply (before the keystroke):

```json
{"ok": true, "pane_id": "...", "workspace_id": "...", "workspace_name": "dev", "key": "enter", "label": "worker-1"}
```

A matched `ifRevision` adds `"revision": <matched value>` before `label`.

Then synthesize the named key on the pane's terminal, outside any bracketed-paste
envelope. Byte-mapped keys (enter/return `\r`, tab `\t`, escape `\x1b`, space, backspace,
ctrl-c `\x03`) are sent as raw bytes through the key-event path with no modifiers so the
PTY line discipline sees them (ctrl-c ⇒ SIGINT); arrow keys are sent as key events with no
text so the terminal encodes them per DECCKM mode (`\eOA` vs `\e[A`).

### 4.7 `pane-capture` → handlePaneCapture

Inputs: `paneID?`, `target?`, `workspaceFilter?`, `lines?`, `includeScrollback`, `settleMs?`.

Validation order:
1. `lines != null && lines <= 0` → `error("lines must be a positive integer (got {lines})")`.
   (The CLI pre-validates, but raw socket clients can send anything.)
1a. `settleMs != null && settleMs <= 0` → `error("settle_ms must be a positive integer (got {settleMs})")`
   (`input.ts:116`). A value above the cap is not an error: the term service clamps it to
   `CAPTURE_SETTLE_CAP_MS` (10000).
2. `resolvePaneTarget` (no `--target` ⇒ capture the caller's own pane, requires
   KELPI_PANE_ID).
3. Defensive pane lookup → `error("pane not found: {uuid}")`.
4. Pane type must be `shell` → `error("pane is not a terminal (type: markdown)")` (the
   actual type raw value: `markdown`/`scratchpad`/`diff`/`web`).
5. Flush a deferred first spawn: a pane whose first spawn is still waiting for a client's
   geometry has no server-side terminal yet, so the handler runs that spawn now
   (`ctx.spawn.flushSpawn(paneID)`, `handlers/pane/input.ts:136`) rather than answering with
   an empty screen. A no-op for every other pane.

Without a reply handle the command is a no-op (a pure read has nothing to drop;
`input.ts:108`). Then asynchronously read the pane's terminal contents (viewport, or viewport
+ full scrollback when `includeScrollback`). If the surface died mid-read →
`{ok:false,error:"pane closed during capture"}`; if the read throws while the pane still
exists (an emulator fault) → `{ok:false,error:"pane capture failed: <error>"}`
(`input.ts:199-209`). Either way the client gets a line rather than waiting for an EOF that
never comes.

The async read (#390, `readCapture`, `input.ts:165-229`): when `settleMs` is given, first wait
on `term.settle(paneID, settleMs)`, which resolves `true` once the pane has had no output for
that long (counted from the call, restarted by every byte fed or resize) and `false` when the
cap is reached first (or when the pane's terminal state is disposed mid-wait, since no quiet
was seen). Then `term.readScreen(paneID, opts)` (`term/service.ts`) drains the pane's pending
VT writes and reads the text, the revision and the cursor (active screen) in the same turn as
the drain loop's last "queue empty" check, with no await after it. So a byte fed after the
flush is never counted in the revision without being in the text, which `await flush()` and
then a read could not promise: a feed could run in the hop before the read resumed. A
pane that closes during the settle wait takes the same `pane closed during capture` path. A
seam without `readScreen` falls back to `flush()` then `capture` / `revision` /
`screenCursor`, and one without `flush` to `captureAsync` / `capture`. Missing reads degrade to
revision 0, cursor `{0,0}`, `alt_screen` false and `settled` true. Apply `tailLines` when
`lines` given:

```
tailLines(text, n):
  if n <= 0 or text == "": return ""
  hadTrailingNewline = text ends with "\n"
  body = hadTrailingNewline ? text without last char : text
  parts = body.split("\n")          // KEEP empty segments
  out = last n parts joined by "\n"
  return hadTrailingNewline ? out + "\n" : out
```

Success reply:

```json
{"ok": true, "pane_id": "...", "workspace_id": "...", "workspace_name": "dev", "text": "…captured lines…\n", "revision": 42, "cursor": {"row": 23, "col": 2}, "alt_screen": false, "label": "worker-1"}
```

`revision`, `cursor` and `alt_screen` are always present. `settled` (bool) is added after
`alt_screen` only when `settleMs` was given.

### 4.8 `pane-move` (directional form) → fire-and-forget

Inputs: `paneID` (required), `direction` (`left|right|up|down`), `focus` (bool, default
false: issue #295). No reply, no errors. Find the workspace whose `panes` contain the pane
(silently drop if none); only when `focus` is true, focus the pane first (the window's move
key bindings send it). Then dispatch the workspace's directional-move action naming the pane
(`paneID`), which swaps it with its neighbour in the layout. A background move (no `focus`,
an agent's `kelpi pane move left`) never touches the focused pane or its history.

### 4.9 `pane-resize` → handlePaneResize

Inputs: `paneID?`, `target?`, `workspaceFilter?`, `ratio?` (`--ratio`), `delta?`
(`--grow` = +delta, `--shrink` = −delta; the CLI encodes both as one signed delta).

1. Resolve via `resolvePaneTarget`.
2. If the workspace has a zoomed pane → `error("cannot resize while a pane is zoomed — un-zoom first")`
   (while zoomed the live layout is a single leaf; the real tree is parked, so a resize
   cannot map to a split).
3. Locate the pane's **immediate enclosing split**: the deepest split node whose direct
   first/second child is the pane's leaf. If none (pane is the sole root leaf) →
   `error("pane {uuid} has no sibling to resize against (it is the only pane in its workspace)")`.
   The result carries `(path, paneIsFirst, direction)` where `path` is the split-path
   string: `"d"` = root split, each appended `L`/`R` navigates into the first/second child
   (e.g. `"dLR"`).
4. Compute the desired **pane share** (the pane's own fraction of the split):
   - `ratio` given → `desiredShare = ratio`.
   - `delta` given → `currentRatio = layout ratio at path, default 0.5 if unreadable`;
     `currentShare = paneIsFirst ? currentRatio : 1 - currentRatio`;
     `desiredShare = currentShare + delta`.
   - Neither → `error("pane resize requires --ratio or --grow/--shrink")`.
5. `clampedShare = clamp(desiredShare, 0.1, 0.9)`;
   `newRatio = paneIsFirst ? clampedShare : 1 - clampedShare` (the split node always
   stores the **first child's** fraction).
6. Rewrite the split node's ratio (the write path clamps to [0.1, 0.9] again) and clear the
   workspace's tracked predefined-layout index (a manual ratio breaks the predefined
   layout, mirroring GUI divider drags).
7. Reply:

```json
{"ok": true, "pane_id": "...", "workspace_id": "...", "workspace_name": "dev",
 "split_path": "dL", "ratio": 0.7, "target_share": 0.3, "label": "coordinator"}
```

(`ratio` = the stored first-child ratio, `target_share` = the clamped share of the target
pane; they differ when the pane is the second child.)

8. Persist state.

### 4.10 `pane-move-adjacent` → handlePaneMoveAdjacent

The CLI form of GUI drag-and-drop. Inputs: `paneID?`, `target` (moved pane), `anchor`
(pane to dock against), `zone` (`above|below|left-of|right-of`, the wire vocabulary of
wire-protocol.md §5.4; the CLI sends exactly those names and the decoder rejects anything
else with `pane-move-adjacent requires zone above|below|left-of|right-of`,
`packages/protocol/src/wire/decode.ts:259`), `workspaceFilter?`, `focus` (bool, default
false: issue #295). Implemented in `packages/daemon/src/handlers/pane/geometry.ts`.

1. Resolve the moved pane via `resolvePaneTarget`.
2. Resolve the anchor via `resolvePaneInWorkspace(movedPane's workspace, anchor)` — the
   anchor **must** live in the same workspace (the layout move operates on one tree).
   Failure → `error("no pane matching '{anchor}' in workspace '{ws.name}'")` (covers
   missing, other-workspace, and ambiguous-label anchors alike).
3. `anchorID == movedID` → `error("cannot move a pane adjacent to itself")`.
4. The reply echoes `zone` exactly as received; the handler converts it to the layout's
   internal edge only for the move itself (`dropZoneForWireEdge`, `geometry.ts:173`).
5. Reply (before the move):

```json
{"ok": true, "pane_id": "<moved>", "anchor_id": "<anchor>", "zone": "below",
 "workspace_id": "...", "workspace_name": "dev", "label": "worker-1"}
```

6. Dispatch the workspace's move-pane action (re-parents the moved pane's leaf onto the
   given edge of the anchor, the same operation as GUI drag-drop) **and** persist state. The
   reducer focuses the moved pane only when `focus` is true (drag-to-dock and
   `kelpi pane move --focus`); a background move leaves the focused pane and its history
   alone (issue #295).

### 4.11 `pane-move-to-workspace` → inline (fire-and-forget, no reply)

Inputs: `paneID` (required), `toWorkspace` (string), `create` (bool), `focus` (bool, default
false: issue #298).

**Background by default (issue #298).** `follow = focus || (paneID == sourceWS.focusedPaneID &&
sourceWS.id == lastActiveWorkspaceID)`. Without `focus` the move is a background move: the
destination keeps its own focused pane, the daemon's active workspace stays, and nothing is
revealed. The one exception is the pane the user is typing in (the focused pane of the active
workspace): leaving the view behind would hand the keyboard to another terminal, so the view
follows it and the keystrokes stay in its PTY. The window's "Move to workspace" sends `true`.

```
sourceWS = workspace whose panes contain paneID; if none: drop.
targetWSID = staticResolveWorkspace(toWorkspace)      // §2.3: UUID, case-insensitive name, slug

if targetWSID == null and create:
  newID = uuid()
  append a NEW workspace:
    name  = toWorkspace verbatim
    slug  = makeSlug(toWorkspace, newID)
    color = nextRandomColor()      // random WorkspaceColor != the trailing workspace's color
    panes = [], layout = empty, focusedPaneID = null
    createdAt = lastAccessedAt = now
  append to topLevelOrder; sidebar scrolls the new workspace into view
  targetWSID = newID

if targetWSID == null or targetWSID == sourceWS.id: drop.
pane = sourceWS.panes[paneID]; if missing: drop.

// Web sidecar: a web pane's tab/URL state lives in ws.webPanes[paneID],
// not on the Pane struct — capture it before removal or the target gets
// a blank pane and `kelpi web url` fails with "web pane state missing".
webState = pane.type == "web" ? sourceWS.webPanes[paneID] : null
// `--here` sources: the parked pane pane.parkedSourcePaneID names, and the one THAT names, and
// so on (`movingCargo`, workspace-feature.md §12.5). Closing the pane in its new workspace
// un-parks its source there; left behind, the source's PTY lives on where nothing reaches it.
parked = the chain of parkedPanes from pane.parkedSourcePaneID, with their webPanes entries

REMOVE from source:
  panes.remove(paneID); webPanes.delete(paneID) if webState
  parkedPanes.remove(parked); webPanes.delete(each parked id that has one)
  syncInputExcluded.delete(paneID)                     // else a later move-back silently re-applies the opt-out
  layout = layout.removing(paneID); currentLayoutIndex = null
  focusHistory: remove all entries == paneID
  if focusedPaneID == paneID:
    focusedPaneID = popFocusFromHistory(excluding paneID) ?? newLayout.allPaneIDs.first
  if searchingPaneID == paneID:
    clear searchingPaneID / searchNeedle / searchTotal / searchSelected
    if pane.type == "markdown": also clear the in-document find highlights for that pane
  if zoomedPaneID == paneID:
    layout = savedLayout.removing(paneID)               // restore the parked tree minus the pane
    zoomedPaneID = null; savedLayout = null

ADD to target:
  panes.append(pane); webPanes[paneID] = webState if any
  parkedPanes.append(parked); webPanes += the parked panes' entries
  if target layout is empty: layout = leaf(paneID)
  else:
    anchor = target.focusedPaneID ?? target layout's first leaf
    layout = layout.splitting(anchor, direction: horizontal, newPaneID: paneID)
  focusCreatedPane(paneID, focus); currentLayoutIndex = null  // #298: background keeps the
                                                              // target's own focus (an empty
                                                              // target still focuses the arrival)
  if follow: activeWorkspaceID = targetWSID             // the app switches to the destination

FINALLY:
  push fresh sync-group snapshots for BOTH source and target to the
  keystroke-broadcast layer (the direct state mutation bypasses the
  per-workspace bookkeeping that normally does this)
  if follow:
    broadcast reveal-pane { workspaceID: targetWSID, paneID }   // the port's active workspace is
                                                              // per client, so "the app switches"
                                                              // is this untargeted fan-out, exactly
                                                              // as a focusing workspace-create
                                                              // (§6.2); #52
  persist state
```

### 4.12 `pane-list` → handlePaneList (pure read)

Inputs: `paneID?`, `workspaceFilter?`, `scope?` (`null | "all" | "current"`). Requires a
reply handle (no-op without one).

Validation:
- `workspaceFilter != null && scope == "current"` →
  `error("workspace and --current are mutually exclusive")`.
- `scope` null or `"all"`: with `workspaceFilter` → strict `resolveWorkspace` or
  `error("workspace not found: {filter}")`, listing that one workspace; without → all
  workspaces (state order).
- `scope == "current"`: requires `paneID` owned by some workspace's `panes`, else
  `error("no workspace contains the requesting pane")`; lists that workspace.
- any other scope value → `error("unknown scope: {scope}")` (empty string when null).

Per workspace, panes are enumerated **tab by tab** in bar order, each tab in **layout order**
(its tree's leaf order; a zoomed tab lists only its zoomed pane, as a zoomed workspace did
before tabs),
skipping ids with no backing pane; parked panes never appear (not in any tree). A background
tab's panes are listed and addressable like the ones on screen (workspace-feature.md §12.6).
`is_focused` is true only for the focused pane of the tab on screen: a background tab
remembers a focused pane, but the user's keys are not there. Once the workspace has two or
more tabs every entry also carries `tab_id`, `tab_number` (1-based position in the bar, the N
of ⌥⌘N) and `is_active_tab` (the tab on screen); with one tab the three are absent
(`handlers/pane/list.ts`). Timestamps: ISO 8601 with internet date-time format.

```jsonc
{"ok": true, "panes": [
  {
    "id": "5B2C…-full-uuid",
    "type": "shell",                       // shell|markdown|scratchpad|diff|csv|image|web
    "workspace_id": "…",
    "workspace_name": "dev",
    "working_directory": "/Users/me/proj",
    "status": "running",                   // idle|running|waitingForInput
    "is_focused": true,
    "is_active_workspace": true,
    "created_at": "2026-08-18T01:02:03Z",
    "last_activity_at": "2026-08-18T01:05:00Z",
    // optional keys — present only when set:
    "label": "coordinator",
    "title": "zsh — proj",
    "git_branch": "main",
    "agent_session_id": "full-session-uuid",
    "agent": "claude",                     // last-known kind, never cleared — NOT "attached now"
    "background_tasks": 2,                 // only when > 0
    "file_path": "/Users/me/notes.md",     // markdown/diff/web panes
    "group_id": "…", "group_name": "Client X",  // only when the workspace is in a group
    "tab_id": "…", "tab_number": 2, "is_active_tab": false   // only with two or more tabs
  }
]}
```

### 4.13 `pane-sync` (`on|off|toggle|status`) → handlePaneSync

Workspace resolution (note: **not** `resolvePaneTarget`):
1. `workspaceFilter` given → strict `resolveWorkspace` or
   `error("workspace not found: {filter}")`.
2. else `paneID` given → `workspaceContainingPane(paneID)` (**parked panes count** here).
3. else → `error("pane sync requires --workspace or KELPI_PANE_ID")` (`handlers/pane/sync.ts:28`).

`action` lowercased: `on` → nextActive true; `off` → false; `toggle` → `!current`;
`status` → reply the current snapshot and stop (read-only, no mutation); anything else →
`error("unknown sync action '{action}' (valid: on, off, toggle, status)")`.

For the mutating verbs the handler dispatches the activation change first
(`set-sync-input-active`, `handlers/pane/sync.ts:87`) and replies with the snapshot of the
resulting state, read back from the store (`replyWithCurrentSync`, `sync.ts:117`). The
reducer clears the excluded set on **every** activation change and no-ops when the value is
unchanged (`store/reducers/agent.ts:115`): so a `sync on` while already on keeps
exclusions, and exclusions staged while sync was off are wiped on the next transition. The
reply therefore always equals final state; the predictive reply of the pre-port app, which
could disagree in the staged-while-off corner case, is deliberately not reproduced (see
Compatibility rationale, item 6).

Sync status reply shape (shared by `status`, `on/off/toggle`, and `exclude/include`):

```jsonc
{
  "ok": true,
  "workspace_id": "…",
  "workspace_name": "dev",
  "active": true,
  "synced_pane_ids": ["<uuid>", "<uuid>"],       // sorted lexicographically by uuid string
  "excluded": [ {"id": "<uuid>", "label": "logs"} ]  // sorted by uuid string; label optional;
                                                     // excluded ids with no live pane are skipped
}
```

`synced_pane_ids` is the computed broadcast group: empty unless sync is active AND at
least two `shell`-type, non-excluded panes qualify (a lone terminal never syncs to
itself); non-shell panes are always filtered out.

### 4.14 `pane-sync-exclude` (exclude/include) → handlePaneSyncExclude

Inputs: `paneID?`, `target` (required), `workspaceFilter?`, `excluded` (bool).
Resolve via `resolvePaneTarget` (same scoping as `pane send`). Dispatch the exclusion
change (`set-sync-input-excluded`, `sync.ts:108`; the reducer no-ops when the pane id isn't
in that workspace's visible panes or when the flag is unchanged), then reply with the
sync-status shape above computed from the updated workspace, and refresh the broadcast
group.

### 4.15 `pane-font-size` → handlePaneFontSize

Inputs: `paneID?`, `target?`, `workspaceFilter?`, and exactly one of `size` (integer 8-32) /
`reset` (the decoder enforces both, wire-protocol.md §6.2).

1. Resolve via `resolvePaneTarget`.
2. If the pane does not render a terminal (not a shell, and not a markdown pane with an
   external `$EDITOR` running) → `error("pane {uuid} is not a terminal pane")`.
3. Dispatch `set-terminal-font-size` with `size`, or null for `reset`. The reducer clamps to
   8-32, no-ops for a non-terminal pane or an unchanged value, and writes
   `Pane.terminalFontSize`, which is persisted (pane-layout.md §13.2).
4. Reply from the stored value: `font_size` is the size, or `null` after a reset.

The window sends this for ⌘= / ⌘- / ⌘0 under `font-size-scope = pane` (config-keybindings.md
§7.6), with the arithmetic already done (`handlers/pane/font-size.ts`).

### 4.16 `pane-clear` → handlePaneClear

Inputs: `paneID?`, `target?`, `workspaceFilter?`.

1. Resolve via `resolvePaneTarget`.
2. If the pane does not render a terminal (as §4.15) → `error("pane {uuid} is not a terminal
   pane")`.
3. Run boot's screen clear (`term/clear-screen.ts`), then reply. A daemon composed without one
   answers `error("clearing a pane is not available on this daemon")`. The clear:
   1. asks the OS whether the pane's shell is at its prompt (`pty/shell-foreground.ts`: its own
      process group is the terminal's foreground group, and it is zsh, bash, fish, tcsh or
      nushell). Only a shell pane is asked; an external `$EDITOR` never is;
   2. flushes the pane's emulator and reads its active screen and cursor;
   3. on the alternate screen, does nothing and answers `cleared: false`,
      `reason: "alternate-screen"`;
   4. otherwise puts the erase into the pane's OUTPUT stream (`KelpiPtyManager.injectOutput`),
      at a prompt the whole screen and the scrollback, elsewhere the scrollback and the rows
      above the cursor's (removed, so the cursor's row becomes the top row), and at a prompt
      writes `0x0c` to that pane's PTY alone
      (`writeDirect`: never mirrored to a synchronised-input sibling) so the shell redraws.
4. Reply `cleared: true`. A clear that throws is answered `error("pane clear failed: …")`.

The window sends this for ⌘K (`clear_screen`, config-keybindings.md §4), and only when the
focused pane's own renderer is not on the alternate screen (`client/src/app/clear-screen.ts`).

### 4.17 Workspace tab verbs

The window's tab gestures (shell-ui.md §3.3) raise the tab actions of workspace-feature.md
§12.5 through twelve WS `command` frames, by id. The control socket carries the same verbs
with names, for `kelpi tab` and agents (§4.17.1). On the WebSocket they ride the pane
lifecycle channel beside `reopen-closed-pane`
(`packages/daemon/src/ws/panes.ts`; the verbs are `packages/daemon/src/ws/workspace-tabs.ts`)
because they are more than a dispatch: a new tab mints ids and may need a PTY, a close ends
PTYs as `pane-close` does, and a move changes which sync group a shell is in, so each refreshes
the sync group of every workspace it touched (§5). Every reply is `{ok: true, …}` or
`{ok: false, error}`, and every new tab id is a fresh UUID.

Shared rules: `workspace_id` is an id, never a name; an absent or unknown one is refused
`"<verb> requires a known workspace_id"`, and a `tab_id` the workspace does not have
`"<verb>: no such tab in '<workspace name>'"`. An `index` is a non-negative integer (anything
else counts as absent). `focus`, where a verb takes it, defaults to true: only `focus: false`
leaves the change in the background.

- **`workspace-tab-new`** `{workspace_id, kind?, url?, index?, focus?, source_pane_id?}`: a new
  tab holding one new pane (`create-tab`), at `index`, else where `new-tab-position` puts it.
  "The focused pane" below, and the tab "next to the current one" follows, is `source_pane_id`'s
  when it names a visible pane of the workspace (the control socket sends its caller, §4.17.1),
  else the tab on screen's focused pane (the window sends none). `kind` is
  `terminal`, `same`, `agent`, `web` or `scratchpad`; absent, `new-tab-opens` decides
  (config-keybindings.md §1.2). `terminal` and `agent` are a shell in the workspace's folder
  (its first repository association's checkout, else the focused pane's directory), and
  `agent` then starts the agent `new-workspace-agent` names in it (Claude for `none`); `same`
  is a blank web pane or an empty scratchpad when the focused pane is one, else a terminal
  where the focused shell really is (the OS is asked first, as a split asks it, and the reply
  waits for the answer; with none, the shell's stored directory, which OSC 7 keeps current);
  `web` is a blank web pane, or one at `url` when it is given (normalized as `web-open` does: a
  bare host gets `https://`, a local one `http://`, and `about:blank` is the blank page); a
  `url` with no `kind` means `web`. `scratchpad` is an empty scratchpad.
  A shell gets its PTY. Reply `workspace_id`, `tab_id`, `pane_id`, `kind` (as resolved, so never
  `same`), and `url` (normalized) for a web tab. Refusals: `unknown tab kind '<kind>': use
  terminal, same, agent, web, scratchpad`; `workspace-tab-new: a url is for a web tab, not a
  <kind> tab`; `workspace-tab-new: url must be a non-empty string`;
  `this daemon cannot start agents` (an `agent` tab on a daemon composed without the agent
  launcher); `the new tab could not be opened` (the create made nothing).
- **`workspace-tab-select`** `{workspace_id, tab_id}`: shows the tab (`select-tab`). Reply
  `workspace_id`, `tab_id`.
- **`workspace-tab-rename`** `{workspace_id, tab_id, name}`: `name` is a string (trimmed; blank
  clears it) or null (named after its focused pane again). Anything else, absence included, is
  refused `workspace-tab-rename requires a name (or null to clear it)`. Reply `workspace_id`,
  `tab_id`.
- **`workspace-tab-move`** `{workspace_id, tab_id, index}`: reorders; `index` counts the other
  tabs and is clamped. Refused `workspace-tab-move requires an index` without one. Reply
  `workspace_id`, `tab_id`.
- **`workspace-tab-close`** `{workspace_id, tab_id}`: closes every pane in the tab, and so the
  tab (`close-tab`; each pane lands in the reopen stack). Refused
  `a workspace keeps at least one tab` for the only tab. Document panes save first, as for a
  pane's close: a save that fails refuses the whole close with its own error. Every pane the
  close removed, one a `--here` close un-parked included, then has its PTY ended and its
  terminal state disposed. Reply `workspace_id`, `tab_id`, `closed` (how many panes the tab
  held).
- **`workspace-tab-close-others`** `{workspace_id, tab_id}`: the same for every other tab, the
  named one left on screen. Same reply; with one tab it closes nothing.
- **`workspace-tab-split-panes`** `{workspace_id, tab_id}`: every pane but the first (layout
  order) gets a tab of its own, after the tab. Refused `the tab has only one pane`. Reply
  `workspace_id`, `tab_id`, `tab_ids` (the new tabs, in bar order).
- **`workspace-tab-merge-previous`** `{workspace_id, tab_id}`: the tab's tree joins the previous
  tab's, side by side, and the tab goes. Refused
  `the first tab has no tab before it to merge into`. Reply `workspace_id`, `tab_id` (the tab
  it went INTO, which is the one left) and `merged_tab_id` (the tab that went).
- **`workspace-tab-move-to-workspace`** `{workspace_id, tab_id, to_workspace_id, focus?}`: moves
  the tab with its panes and tree to the end of the other workspace's bar; with `focus` it is
  shown there and that workspace becomes the daemon's active one. A workspace's only tab moves
  too, leaving an empty tab behind. Refusals: `workspace-tab-move-to-workspace requires a known
  to_workspace_id`, `the tab is already in that workspace`, `the tab could not be moved`.
  Reply `workspace_id` (the DESTINATION), `tab_id`.
- **`workspace-tab-duplicate`** `{workspace_id, tab_id, focus?}`: Duplicate Tab
  (`duplicate-tab`, workspace-feature.md §12.5): a copy of the tab just after it, with its name,
  tree and ratios and a fresh pane of the same kind for every pane in it, shown unless
  `focus: false`. The daemon first asks the OS where each shell in the tab really is, so the
  reply waits; it then re-reads the tab, mints a pane id for every pane it holds by then (and a
  web tab id for each web pane), dispatches once and spawns the copies' shells there. A copy
  never carries its source's label or agent session, and no agent is started. Refusals: the
  shared ones, and `the tab could not be duplicated`. Reply `workspace_id`, `tab_id` (the NEW
  tab), `pane_ids` (the copies, in the tab's layout order).
- **`pane-move-to-new-tab`** `{pane_id, index?, focus?}`: takes the pane out of its tab into a
  new tab at `index`, else just after its tab; a pane alone in its tab moves that tab to
  `index` instead. Refused `pane-move-to-new-tab requires a pane in a tab` (no `pane_id`, or an
  unknown or parked pane). Reply `workspace_id`, `pane_id`,
  `tab_id` (the tab the pane is in afterwards).
- **`pane-move-to-tab`** `{pane_id, tab_id, target_pane_id?, zone?, focus?}`: puts the pane into
  another tab of its own workspace, beside `target_pane_id` on `zone`; without a `zone`, to the
  right of `target_pane_id`, else of that tab's focused pane. `zone` is a wire edge, `above`,
  `below`, `left-of` or `right-of`, as `pane-move-adjacent` takes it (§4.10). Refusals:
  `pane-move-to-tab requires a pane and a tab of the same workspace`,
  `unknown zone '<zone>': use above, below, left-of, right-of`. A pane already in that tab
  changes nothing. Reply `workspace_id`, `pane_id`, `tab_id`.

#### 4.17.1 On the control socket

The control socket answers the same verbs, plus `workspace-tab-list`, with the control
socket's conventions (`packages/daemon/src/handlers/pane/tabs.ts`, wire-protocol.md §6.10).
Each handler resolves what was named, then runs the verb above on the same channel, built per
command so it reads the settings of the moment:

- **Addressing.** `workspace` is a name-or-id (§2.1, strict). Absent, the workspace holding
  the tab named by id (`tab_id`, or a `tab` that is a tab's UUID: tab ids are unique across
  workspaces), else the workspace of `pane_id` (the caller), else the active one. A `pane_id`
  that names no visible pane (closed, or parked behind a `--here` open) is refused as the pane
  verbs refuse it: `origin pane '<id>' no longer exists; pass --workspace <name-or-id> to
  address a tab in another workspace`, never a fall back to the workspace on screen. `tab` is a
  1-based number, a tab id, a name the user gave the tab (exactly, then ignoring case), or the
  title the bar derives from an unnamed tab's pane (`workspaceTabTitle`, the same two ways).
  A user's name always wins over a derived title, so a program that sets its terminal title
  (or a page its `<title>`) can neither shadow a named tab nor make its name ambiguous; two tabs
  that match at the same step are refused, never guessed. A number in range is
  always the position; one past the last tab is tried as a title before it is refused (`no
  tab <n> in workspace '<name>' (it has <count> tabs)`), so a tab named "7" stays reachable in
  a two-tab workspace. A verb on one tab that names none takes the tab holding `pane_id`, else
  is refused `name a tab in workspace '<name>': a number, an id or a title`.
  `pane-move-to-tab` and `pane-move-to-new-tab` resolve their pane as every pane-target
  command does (§2.4, `target` then `pane_id`), and the `tab`, and an `anchor`, within that
  pane's workspace; the anchor must be in that tab. An anchor in the pane's OWN tab moves it
  beside that pane, as `pane-move-adjacent` does (§4.10), rather than reporting a move that
  changed nothing.
- **Blank is refused, never absent.** Absent `tab` or `workspace` means the caller's own, so a
  present but blank `tab`, `tab_id`, `workspace`, `workspace_id`, `to_workspace`,
  `to_workspace_id`, `anchor` or `target_pane_id` (an unset variable: `kelpi tab close "$T"`)
  is refused at decode with `<field> is empty (an unset variable?)`, before anything is
  resolved; the CLI refuses it before sending.
- **The WS shape is accepted.** A line written for the window (`workspace_id`, `tab_id`,
  `to_workspace_id`, and `target_pane_id` for `pane-move-to-tab`) acts on exactly what it
  names: each id resolves by id only, and giving both spellings of one (`tab` and `tab_id`) is
  refused. Before, those keys were unknown and dropped, and the verb fell back to the caller's
  own tab.
- **Destination.** `workspace-tab-move-to-workspace`'s `to_workspace` resolves as
  `pane-move-to-workspace`'s does (§2.3, lenient: an id, then a name in any case, then a slug).
- **Background by default.** Absent `focus` is false (#295), where the WS frames read it as a
  gesture; the handler always sends the channel an explicit `focus`.
- **Positions.** `index` is the tab's 0-based position once placed (an `index` past the end is
  the end; negative is refused), `at_end` the end. `workspace-tab-move` refuses a position past
  the last tab: `no position <n> in workspace '<name>' (it has <count> tabs)`.
- **`workspace-tab-new`** takes `name` too, which renames the new tab once it exists, and
  passes `url` through (a web tab at that address; `kelpi tab new --url`). When `pane_id` is a
  pane of the workspace, the handler sends it to the channel as `source_pane_id`: a tab with no
  position goes just after the CALLER's tab (not the one on screen) unless "New tabs go" says
  the end, and `kind: "same"` copies the caller's pane, a shell in the directory it is in now.
  The window sends no `source_pane_id`, so its tabs follow the tab on screen and its focused
  pane.
- **Closing over agents.** `workspace-tab-close` and `workspace-tab-close-others` refuse when
  the panes they would end (the shells a `--here` open parked behind them included, the caller's
  own pane not) hold agent sessions, counted as `workspace-delete` counts them (§2.3: running,
  waiting for input, or resumable): `tab <n> has <counts>; pass --force to close anyway` (or
  `the other tabs of workspace <name> have …`), with `active_agents`, `running`, `waiting` and
  `inactive` beside the error. `force: true` closes anyway. The WS verbs above never ask; the
  window raises its own confirmation (`TabCloseGate`) first.
- **Replies** add `workspace_name` and `tab_number`, as both stand after the change, to the
  channel's reply (wire-protocol.md §6.10 lists the extras per verb). A `name` in a reply is
  the name as stored (trimmed; null once a blank rename has cleared it), not as typed.
- **Refusals** of its own: `the pane is alone in its tab already` (`pane-move-to-new-tab`; move
  the tab instead), `the pane is in that tab already` (`pane-move-to-tab` without an anchor),
  `no pane matching '<anchor>' in that tab`. A verb the channel does not know answers
  `this Kelpi does not support <verb>`.

`workspace-tab-list` `{workspace?, pane_id?, all?}` answers every tab of one workspace (or of
all, with `all`) in bar order: `id`, `number`, `name` (null while unnamed), `title`,
`workspace_id`, `workspace_name`, `pane_ids` (layout order), `pane_count`, `is_active`,
`status` (the busiest pane's) and `zoomed`.

---

## 5. Cross-cutting pane/workspace bookkeeping

- **refreshSyncGroup**: every state change that alters a workspace's pane set, sync flag,
  or exclusion set must push the freshly computed `syncedPaneIDs` snapshot for that
  workspace into the keystroke-broadcast layer. Handlers that dispatch workspace actions
  get this for free (the workspace reducer does it); `pane-move-to-workspace` mutates
  state directly and therefore pushes snapshots for **both** source and target workspaces
  explicitly.
- **persistState**: state persistence is debounced (500 ms full-state serialize) and is
  triggered by the store itself: boot subscribes the persistence layer to every store
  change (`packages/daemon/src/boot/compose.ts:883`), so every dispatched action schedules a
  save and no handler needs an explicit persist (the pane handlers never call one; the app
  handlers' `deps.persist()` calls are redundant with the subscription). The one exception
  is `session-end`, which forces an immediate flush via `persistNow`
  (`handlers/app/events.ts:60`) so a cleared session id survives a crash before the next
  launch (issue #178).
- **sidebarScrollTarget**: the Swift recorded a workspace or group created over the socket
  as the sidebar scroll target so the GUI scrolled the new row into view (issue #187). The
  daemon has no sidebar, so the port reaches clients two different ways (issue #57 sh-13):
  - A FOCUSING `workspace-create` (`focus: true`: a window gesture or `--focus`) broadcasts
    `reveal-pane` to EVERY attached client (`revealCreatedWorkspace`,
    `handlers/app/workspaces.ts`), and each client's reveal handler activates the workspace
    and queues the scroll. A BACKGROUND create (no `focus`, issue #307) is not revealed: each
    client notices the new workspace arrive in its mirror and scrolls its sidebar to the row,
    with a short highlight, without activating it (`packages/client/src/app/new-workspace-cue.ts`).
  - `group-create` scrolls only the client that issued the request, off the reply's
    `group_id` (`packages/client/src/App.tsx:1225`). A new group is an empty header that
    activates nothing, so other windows are left where they are. The `deps.scrollTarget`
    call in `handlers/app/groups.ts:89` is the Swift seam kept for an in-process consumer;
    boot wires none (`handlers/app/context.ts:173` defaults it to a no-op), so over the
    socket it is inert by design.

---

## 6. Workspace command handlers

### 6.1 `workspace-list` → handleWorkspaceList (pure read)

Input: `group?` (name-or-id filter), `parent?` (name-or-id filter; app-state-core.md §2.9).
Requires a reply handle.

- `parent` given → an empty or whitespace one is `error("parent must name a workspace (got an
  empty value)")` (never "no filter": that would list every workspace); otherwise strict
  `resolveWorkspace` or the §6.4 resolution errors (`workspace not found: …` / `workspace name
  is ambiguous: … (use the id)`). The filter set is that workspace's `childOrder`, and the reply
  adds top-level `parent_id` / `parent_name` for the resolved parent, so a caller can tell it
  from an older daemon's unfiltered reply. With `group` as well, both apply.

- Non-empty `group` filter → `resolveGroup` (strict) or
  `error("no group matches '{filter}'")` — an unknown/ambiguous group is an **error**, not
  an empty list, so scripts can tell "no such group" from "empty group". The filter set is
  the group's `childOrder` members and the workspaces nested under them.
- Ordering: walk the sidebar's top-level order; a workspace entry contributes itself, a
  group entry contributes its members in child order (**regardless of the group's
  collapsed state**, unlike the GUI's visible order), and every workspace is followed by
  the workspaces nested under it (regardless of `childrenCollapsed`). Dedupe throughout. Then append any
  workspace unreachable through the top-level order, in state order, so a recoverable
  ordering inconsistency can never hide a workspace from the CLI. Finally apply the group
  filter, preserving order.

Entry shape (timestamps plain ISO 8601):

```jsonc
{"ok": true, "workspaces": [
  {
    "id": "…", "name": "dev", "color": "blue",           // red|orange|yellow|green|blue|purple|pink|gray|black|white
    "pane_count": 3,
    "is_active": true,
    "created_at": "2026-08-18T01:00:00Z",
    "last_accessed_at": "2026-08-18T02:00:00Z",
    "labels": ["wip", "client-x"],                        // always present, possibly []
    "muted": false,                                       // always present (§6.7)
    // optional:
    "icon": "emoji:🔥",                                   // absent for the letter avatar (§6.9)
    "last_activity_at": "2026-08-18T02:05:00Z",           // max of the panes' lastActivityAt; absent with no panes
    "agent_session_id": "…",                              // the FIRST pane carrying one
    "group_id": "…", "group_name": "Client X",            // absent for top-level workspaces; a nested one reports its parent's group
    "parent_id": "…", "parent_name": "orchestrator",      // absent unless nested (app-state-core.md §2.9)
    "repos": [                                            // absent when it has no repo associations
      {"repo_id": "…", "repo_name": "kelpi", "repo_path": "/code/kelpi",   // name/path absent if unregistered
       "worktree_path": "/code/kelpi", "branch": "main"}                   // branch absent when unknown
    ]
  }
]}
```

### 6.2 `workspace-create` → handleSocketWorkspaceCreate

Inputs: `name?`, `path?`, `color?`, `group?`, `profile?`, `worktree?`, `branch?`,
`updateMain?` (bool; absent is not false, see (a) step 2), `repo?`, `muted` (bool, default
false), `groupDefaults` (bool, default true; app-state-core.md §5.5), `startAgent?` (the raw
string), `agentPrompt?`, `sendPrompt` (bool, default false). `workspaceName = name ??
"Workspace"`. All three branches carry `muted` on the `create-workspace` action itself, so a
muted workspace is muted from its first frame and its first pane never notifies (§6.7), and
all three success replies echo `muted`, the state the workspace was created in, so a caller
can tell a daemon that predates the field (it drops it and creates the workspace unmuted).
`icon?` is the same: validated first, by the rule `workspace-icon` uses (§6.9), so a refused
icon fails the create before any branch runs (no workspace, group or worktree is made); then
carried on the `create-workspace` action, so the workspace has it from its first frame; and
echoed as `icon` in every success reply, but only when one was set.

A `name` that starts with an emoji gives it up as the icon (§6.8), unless the create carries
an `icon` of its own or `keepEmoji` (bool, default false), either of which keeps the name
whole. Every success reply's `workspace_name` is the name AS STORED and its `icon` the lifted
emoji: `name: "🔥 auth"` answers `workspace_name: "auth"`, `icon: "emoji:🔥"`. The two
branches that reply before the reducer runs compute the same split for the echo.

Nesting (app-state-core.md §2.9): `parent?` (workspace name-or-id) and `parentPaneID?` (a pane
UUID; the workspace holding it) are resolved after the icon and before any branch, so a bad
one creates nothing: an empty or whitespace `parent` → `error("parent must name a workspace (got
an empty value)")` (an empty `parentPaneID` likewise); both given → `error("give either parent or
parent_pane_id, not both")`;
either with a non-empty `group` → `error("a nested workspace follows its parent's group: pass a
parent or a group, not both")`; `parent` unresolved → `error("parent " + <the §6.4 resolution
error>)`; pane unknown → `error("no pane matches '{id}', so there is no workspace to nest
under")`; parent nested itself → the `nestingRefusal` text. The resolved `parentID` rides on the
`create-workspace` action in every branch (so the reducer places the workspace in the parent's
`childOrder`); the group-default repository and worktree switch come from the parent's group
(`groupIDForWorkspace(parent)`), so a nested create reaches (d) or (a) exactly like a create in
that group, but no group is ever created or echoed. Every success reply of a nested create
carries `parent_id` and `parent_name`. Branch (b) uses the resolved parent. The other branches
look up the created workspace's parent.

`collapse_parent: true` requires a resolved parent and background creation. The handler rejects
other combinations before starting any effects. The reducer collapses a parent that had no
children yet as it appends the child, leaves a parent that already had children as it is, and
preserves the group's visibility. The handler reads back
`parent_collapsed` after dispatch. With this option, branch (b) replies after the store update
and before spawning the pane, starting an agent, or persisting.

(a) and (d) await git before they create anything, and the parent can be deleted, or nested
under another workspace, meanwhile, so both check it again (`lostParent`) once git is done. (d)
has created nothing, so it fails whole with `parent '<name>' was deleted while the workspace was
being created` (or `… changed while …: <nestingRefusal>`), saving any repo it registered. (a) has
its worktree on disk, so, like a cancel that arrives after git (graft-git.md §8.5.2), it completes
at the top level and the reply carries `parent_lost: true` and `parent_lost_reason` instead of
`parent_id`.

**Starting an agent** (`startAgent`, `agentPrompt`, `sendPrompt`; the wire contract is
wire-protocol.md §6.3, what happens in the pane is agent-lifecycle.md §6.5). Checked FIRST, before
any branch's own checks, mutations or git work (`prepareAgentLaunch`,
`packages/daemon/src/handlers/app/workspaces.ts`), in this order:

1. `startAgent` present but not `claude` / `codex` (case-insensitive, `parseStartAgent`) →
   `error("unknown agent '<value>' (expected claude or codex)")`;
2. `agentPrompt` present (even empty) or `sendPrompt` true without `startAgent` →
   `error("agent_prompt and send_prompt need start_agent")`;
3. `normalizeAgentPrompt(agentPrompt ?? "")`: a NUL or more than 100000 bytes is its error;
4. a non-blank normalized prompt is written to a prompt file (`deps.agentLauncher.preparePromptFile`)
   → on failure `error("could not write the prompt file: <reason>")`.

A refusal mints no id and changes nothing (no workspace, group, repo row or git command). After
that, on every branch: the reply handle is wrapped (`agentReply`) so that every success reply
echoes `start_agent` (the lowercase kind) and, when a file was written, `prompt_file`, and every
failure reply (any branch's own refusal, a git failure) first removes the prompt file; and
`dispatchCreate` hands the id of the pane `spawnFirstPane` actually spawned to
`deps.agentLauncher.start({ paneID, workspaceID, request, originClientID: reply.originClientID })`
right after the spawn is asked for. The launcher reports the outcome later, as an `agent-launch`
frame (agent-lifecycle.md §6.5.6). Reply-before-effect is unchanged: on (b) and (c) the reply,
echo included, still goes out before the workspace exists. A handler table built without an
`agentLauncher` gets `INERT_AGENT_LAUNCHER`, which starts nothing and refuses any prompt
(`could not write the prompt file: agent launch is not available`).

Four branches, checked in this order ((d) is checked before (b) and (c)):

#### (a) Worktree branch (`worktree` non-null, non-empty) — issue #222

1. **Group pre-resolution** (`trimmedGroup` = trimmed `group`): if given,
   `resolveGroup` must succeed → resolvedGroupID. If it fails but **any** group has that
   exact name → `error("group name is ambiguous: {g} (use the id or rename an existing group)")`;
   otherwise →
   `error("unknown group: {g} — --worktree only supports existing groups; create it first (`kelpi group create`) or omit --group")`.
   The worktree path never creates a group (a failed async worktree add would orphan it).
2. `repoPathRaw = repo ?? groupRepo?.path ?? path`, where `groupRepo` is the resolved
   group's default repository when `groupDefaults` is true (app-state-core.md §5.5); missing/
   empty → `error("--worktree requires a source repo (pass --repo <path>)")`. Standardize
   the path. `updateMain = updateMain ?? (groupDefaults && group.createWorktree)`: a group
   whose switch is on makes update main the default, and an explicit `false` opts out.
3. Sanitize names with the shared git-name sanitizer (preserves `A-Za-z0-9/._-`, collapses
   everything else — and runs of `-`/`/`/`.` — to single separators, trims leading/trailing
   `-/._ `; returns null when nothing survives):
   - `folderName = sanitize(worktree)` or `error("\"{worktree}\" isn't a usable worktree name")`
   - `worktreeBranch = branch (if non-empty) else worktree`;
     `safeBranch = sanitize(worktreeBranch)` or `error("\"{worktreeBranch}\" isn't a usable branch name")`
4. Find the source repo in the repo registry by standardized path, or mint a new
   `Repo{ id: uuid(), path, name: lastPathComponent }` (registered on success). On success
   an already-registered source repo is marked manually kept (`isAutoDiscovered = false`)
   so the registry GC can never collect the parent of a worktree the user built on purpose;
   a new repo is registered the same way (`handlers/app/workspaces.ts:300`, §GIT-103).
5. `worktreePath = resolvedWorktreeBasePath(repoPath) + "/" + folderName`. The base path
   setting expands `~` and a `<repo>` placeholder (`<repo>` at the start ⇒ the full repo
   path; elsewhere ⇒ the repo's directory name).
6. Pre-mint the workspace id. Then **asynchronously** (`deps.worktrees.add`, which boot
   binds to `performWorktreeAdd` in `packages/daemon/src/git/worktree-add.ts` with the shared
   prefetch cache, graft-git.md §8.3; a table built without it uses `git.worktreeAdd`):
   - `updateMain == false`: decided from refs before git runs, never from git's (localized)
     stderr (`decidePlainWorktreeAdd`, graft-git.md §8.3): a local branch `<safeBranch>`
     (`git show-ref --verify --quiet refs/heads/<safeBranch>`) is attached with
     `git worktree add <worktreePath> <safeBranch>`; a name that already names a commit (a tag,
     a SHA, `origin/<b>`: `rev-parse --verify --quiet <safeBranch>^{commit}`) is checked out
     detached at it (`--detach`), no branch made; a branch only one remote has (or the one
     `checkout.defaultRemote` names) is branched from it
     (`-b <safeBranch> <worktreePath> refs/remotes/<r>/<b>`, with no `--track`, so
     `branch.autoSetupMerge` decides its upstream); anything else is
     `git worktree add -b <safeBranch> <worktreePath>` off current HEAD. The one command's
     stderr feeds `worktreeErrorMessage`, so a branch checked out elsewhere reports exactly
     that, not "a branch named ... already exists".
   - `updateMain == true`: resolve the repo's default branch (the local
     `refs/remotes/origin/HEAD` first, `git ls-remote --symref` only when that is not usable,
     then `main`); refuse a `safeBranch` that already exists locally
     (`rev-parse --verify --quiet refs/heads/<b>`) with
     `branch '<b>' already exists, and update main always creates a new branch off origin/<default>: choose another worktree or branch name, or turn off update main to check out the existing branch`
     (no fetch is made); else fetch that ONE branch
     (`git fetch --no-tags origin +refs/heads/<def>:refs/remotes/origin/<def>`, or join a
     running prefetch, or skip it after one under 60 s old), then
     `git worktree add -b <safeBranch> <worktreePath> origin/<default>`.
   - Issue #294: `deps.worktrees.begin()` decides per create whether it is `detailed` (bundled
     git: steps and cancel) or not (a plugin provider: one `detailed:false` frame, and
     `reply.uncancellable()`), and every run sits behind the per-(repo, path) and per-(repo,
     branch) guard, which refuses a concurrent second create with `WorktreeBusyError`.
   - Issue #294, WS requesters only: when the reply handle has `progress` (§1), the step
     list is streamed through it, throttled to one frame per 150 ms and flushed before the
     reply; when it has `signal`, `workspace-create-cancel` aborts the create, which kills git
     and removes only what it created, then fails with `worktree create cancelled`. A cancel
     after `worktree add` returned is too late and the create completes (graft-git.md §8.5.1,
     §8.5.2).
   - On success: dispatch workspace creation seeded with the worktree (name, color,
     `repos:[sourceRepo]`, resolved groupID, profile, the pre-minted id, and a worktree
     seed `{path, branchName}` so the first pane opens in the worktree and a repo
     association is attached). Reply:

     ```json
     {"ok": true, "workspace_id": "…", "workspace_name": "feature-x",
      "worktree_path": "/Users/me/worktrees/feature-x", "branch": "feature-x",
      "update_main": true, "repo_path": "/Users/me/code/app", "group": "Client X"}
     ```
     (`group` present only when a group was resolved; `update_main` is the value used and
     `repo_path` the standardized source repo.)
   - On failure: `{ok:false, error: worktreeErrorMessage(err)}` where the message is
     derived from git's stderr: prefer the **last** line starting with `fatal:`/`error:`
     (case-insensitive), else the last non-empty line, else the whole stderr, else the
     generic error description. (git prints "Preparing worktree (…)" *before* the real
     fatal line, so first-line reporting is wrong.)
   - The CLI runs this command with an extended read timeout (slow `git fetch`).

#### (d) Repository branch (no worktree; a `repo`, or an existing group's default repository)

`repoToAssociate = repo ?? (groupDefaults ? existingGroup's default repository path : nil)`
(app-state-core.md §5.5). When it is set, the create is asynchronous (it resolves the path
with git) and replies AFTER the effect, like (a):

1. Ambiguous `group` name → the same ambiguity error as (c), before anything else.
2. Pre-mint the workspace id. The group's repository is used as registered, by id, with no git
   work (a registered subfolder or linked worktree row stays that row). A `repo` path is
   resolved (`handlers/app/repos.ts` ▸ `resolveRepo`): a path the registry holds exactly is
   that row, as is; any other path inside a checkout names that checkout's main repository,
   which is registered (manual) when the registry lacks it; anything else →
   `error("{path} is not inside a git repository")` with **nothing** created (no workspace,
   no group). A repo reached this way that was auto-discovered is promoted to manual.
3. The association is `{repoID, worktreePath: the checkout, branchName: its current branch
   (best effort), isAutoDetected: false}`.
4. Re-resolve the group (it may have changed while git ran): ambiguous → the error; unknown
   → create it, as (c) does.
5. Dispatch the create with that association, `workingDirectory = path ?? the checkout`.
6. Reply `{"ok": true, "workspace_id", "workspace_name", "muted", "repo_path", "group"?}`.

A group with no default repository (or `groupDefaults: false`) and no `repo` falls through to
(b) / (c), which normally reply before the effect. The New Workspace sheet
always sends `groupDefaults: false`: it associates the user's chosen repos itself.

#### (b) Top-level branch (no worktree, `group` missing or whitespace-only)

Pre-mint the id and **reply immediately** for an ordinary create —

```json
{"ok": true, "workspace_id": "…", "workspace_name": "Workspace"}
```

— then dispatch workspace creation with `name`, `color`, `workingDirectory = path`,
`profileName = profile`, and the pre-minted id (that action appends the workspace with one
pane, spawns its surface, activates it, persists). After every successful branch of this
command, when the request carries `focus: true`, the handler also broadcasts
`{type: "reveal-pane", workspaceID, paneID}` to the attached clients
(`revealCreatedWorkspace`, `handlers/app/workspaces.ts`): the active workspace is per client,
and the reducer's `lastActiveWorkspaceID` moves only what `workspace list` calls active, so
without the reveal the user's other windows would stay on the old workspace. Clients treat it
as "activate the workspace, then focus the pane"; the issuing client activates from the reply
as well (so for a gesture the broadcast is the backstop for the OTHER windows), and arriving
twice is idempotent.

**Background by default (issue #307), every branch.** Without `focus: true` the action carries
`focus: false`: the reducer leaves `lastActiveWorkspaceID` where it was (unless no workspace is
active at all, when the new one takes it), appends the row to the end of its scope (parent's
children, group, or top level) regardless of `new-workspace-placement`, and broadcasts no
`reveal-pane`. The destination opens unless `collapse_parent: true` was requested, which leaves
it closed or as it was (see above). The daemon
and the windows keep agreeing by moving neither. That replaces run-B L3's "move both" (a CLI create used to
move ACTIVE without moving the windows, and an agent's follow-up `kelpi pane create` landed
somewhere the user could not see); an agent now names `--workspace` for its follow-ups.

#### (c) Group branch (no worktree, non-blank `group`)

1. Ambiguity pre-check **before any mutation**: `existingGroup = resolveGroup(trimmed)`;
   if null but any group has that exact name →
   `error("group name is ambiguous: {g} (use the id or rename an existing group)")`.
2. Pre-mint the workspace id; construct the workspace inline:
   `color = color ?? nextRandomColor()`; the built-in single starter pane's
   `workingDirectory = path` when given;
   `profileName = normalizedAssignment(profile)` (trims; empty or `"default"` ⇒ null).
3. Capture `previousActiveID` (the currently active workspace) **before** activating the
   new one — it anchors near-selection placement.
4. Append the workspace to state and the top-level order; make it active; set the sidebar
   scroll target.
5. Resolve or create the group: use `existingGroup.id`, or append a brand-new group
   `{id: uuid(), name: trimmed}` to state + top-level order.
6. Placement index inside the group's child order, honoring the user's
   new-workspace-placement setting: `endOfList` ⇒ append (null index); `nearSelection` ⇒
   the slot right after `previousActiveID`'s position in the target group's child order
   when present, else append. (A freshly created group has an empty child order, so both
   modes append.)
7. **Reply**: `{"ok": true, "workspace_id": …, "workspace_name": …, "group": "<trimmed name>"}`.
8. Effects: (i) spawn the first pane's terminal surface with env resolved from the
   assigned profile (falling back to the built-in `default` profile), and (ii) dispatch
   move-workspace-to-group(workspaceID, groupID, index) — which itself persists, so no
   explicit persist here (it would race). Placing the workspace into the group also
   force-expands the target group (`isCollapsed: false`,
   `store/reducers/workspaces.ts:139`), so the new row is visible in the sidebar. The
   `reveal-pane` broadcast described under (b) fires here too.

### 6.3 `workspace-move` → handleSocketWorkspaceMove (fire-and-forget)

Inputs: `nameOrID`, `group?`, `index?`. Strict `resolveWorkspace`; null ⇒ silent no-op.
`group == null` (or an empty string, `handlers/app/workspaces.ts:522`) targets the top
level; non-null must resolve via `resolveGroup` (creation deliberately unsupported here, 
that's `workspace-create --group`), null ⇒ silent no-op. Dispatch
move-workspace-to-group(workspaceID, groupID-or-null, index, expandOnDrop).

`expandOnDrop` carries the `expand-group-on-workspace-drop` setting (SET-012, default on;
read live through `deps.expandGroupOnDrop`, `handlers/app/context.ts:70`). With the setting
off, moving a workspace into a collapsed group leaves the group collapsed around the row it
just swallowed (`workspaces.ts:528`). The sidebar's drag-and-drop is this same verb, so the
setting is applied at the verb rather than at the gesture and governs the CLI form as well.

### 6.3a `workspace-nest` → handleWorkspaceNest (request/response)

Inputs: `nameOrID`, `parent` (name-or-id), `index?`. app-state-core.md §2.9.

```
ws = resolveWorkspace(nameOrID) or error(<the §6.4 resolution error>)
if parent.trim() == "": error("parent must name a workspace (got an empty value)")
parent = resolveWorkspace(parent) or error("parent " + <the §6.4 resolution error>)
refusal = nestingRefusal(state, [ws.id], parent.id)   // nested parent / has children / itself
if refusal: error(refusal)
dispatch nest-workspaces([ws.id], parent.id, index)
persist
reply {"ok": true, "workspace_id", "workspace_name", "parent_id", "parent_name",
       "index": <its position in the parent's childOrder after the move>}
```

Un-nesting is §6.3: `move-workspace-to-group` detaches from parent workspaces as well as groups.

### 6.4 `workspace-delete` → handleWorkspaceDelete

Inputs: `nameOrID`, `force` (bool), `cascade` (bool; app-state-core.md §2.9), and the worktree
cleanup fields `worktree_paths`
(string[]), `force_worktree_paths` (string[]), `prune_worktrees` (bool), `delete_branches`
(bool), `batch_ids` (string[])
(graft-git.md §8.7). (The CLI's bulk form loops one message per id; `--prune-worktree`
sends `prune_worktrees`.)

```
ws = resolveWorkspace(nameOrID)
if ws == null:
  // Distinguish ambiguity from absence for actionable scripting errors:
  if nameOrID is not a UUID and count(workspaces where name == nameOrID) > 1:
    error("workspace name is ambiguous: {nameOrID} (use the id)")
  else:
    error("workspace not found: {nameOrID}")

// Last-workspace guard — matches the GUI's disabled Delete item; deliberately
// stricter than the ⌘W close-last-pane path (which can reach zero workspaces).
if total workspace count <= 1:
  error("refusing to delete the last workspace")

// Agent-panes guard — visible OR parked panes whose status != "idle" OR
// agentSessionID != null. Buckets are mutually exclusive (agent-lifecycle §11).
agents = workspaceAgentSummary(ws)
if !force and agents.total > 0:
  reply {"ok": false,
         "error": "workspace {ws.name} has {describeAgentSummary(agents)}; pass --force to delete anyway",
         "active_agents": agents.total,
         "running": agents.running, "waiting": agents.waiting, "inactive": agents.inactive}
  // Each nonzero bucket names its own count and kind; active_agents includes inactive sessions.
  return
```

With `cascade`, `doomed = [ws, ...ws's live nested workspaces]` and every step covers all of
them: the last-workspace guard is `workspaces.length <= doomed.length`; the agent guard sums the
buckets across `doomed` (the error names `workspace {ws.name} and its nested workspace(s)
have …`); `prepareDocumentClose`, the pane kills and `refreshSyncGroup` cover every doomed
workspace; one `delete-workspaces` dispatch removes them together (so no child is promoted on
the way); each is an owner of its own worktrees for the cleanup and is remembered for later
batches; and the reply adds `"deleted_children": [<ids>]` and `"deleted_child_names": [<names>]`
(index for index). Without `cascade` the reducer
promotes the nested workspaces into the deleted one's slot. The GUI's `delete-workspace` maps
its `cascade_children: true` onto `cascade`.

The last-workspace guard has one caller allowed past it: the handler takes an `allowLast`
flag and the guard is `state.workspaces.length <= 1 && !allowLast`
(`handlers/app/workspaces.ts:475`). `allow_last` is deliberately **not** a wire field: the
decoder never reads it (`packages/protocol/src/wire/decode.ts:325`), so nothing arriving over
the control socket can set it and `kelpi workspace delete` still refuses. The GUI's own
`delete-workspace` verb sets it when ⌘W closes the last pane of the last workspace, so that
path runs through this handler and can reach zero workspaces (§WS-156 / §APP-067).

Success reply, sent before the delete executes:

```json
{"ok": true, "workspace_id": "…", "workspace_name": "feature-x", "path": "/Users/me/worktrees/feature-x"}
```

`path` = the working directory of the first **shell** pane, falling back to the first pane
of any type; omitted when the workspace has no panes. Then dispatch workspace deletion
(closes remaining panes/surfaces, removes from orders, fixes active workspace, persists).

**With worktree cleanup** (`worktree_paths` non-empty, or `prune_worktrees`), the reply
moves AFTER the git work, because it is where each worktree's outcome is:

```
exited = wait for every killed pane that had a live PTY to exit, at most 2 s
         (listening starts BEFORE the kills, so an immediate exit is not missed)
kill panes; dispatch delete; refreshSyncGroup; persist      // exactly as without cleanup
remember {ws.id, rows, path, exited} for 2 min              // every delete, cleanup or not
owners = [ws] + remembered workspaces named by batch_ids    // claimed once; others ignored
await every owner's exited
rows = owners' repoAssociations
       prune: + each owner's `path` worktree root (resolveRepoRoot), a row with no id
       paths: only rows whose canonical path was named
plan = planWorktreeCleanup(current state, rows, excluding: owners)   // graft-git §8.7
       prune: keep only managed candidates
results = removeWorktrees(plan, delete_branches,
                          force: paths ∩ force_worktree_paths)   // forceable ones only; prune never forces
reply {ok, workspace_id, workspace_name, path?, worktrees: [results…,
       paths: a skipped row → {association_id?, worktree_path, removed:false, error:"the main checkout, not a worktree"},
       paths: a path no owner had a row for → {worktree_path, removed:false, error:"not a worktree of the deleted workspaces"}]}
```

A worktree the plan blocks, or git refuses, is an entry, never a failed reply: the workspace
is deleted either way. The plan reads the state AFTER every owner is deleted, so a worktree
only the batch used is removable, while a `batch_ids` workspace that was never deleted is
still in the state and still blocks it.

Legacy `reply == null`: guards still apply; delete dispatched on success, dropped silently
on failure.

### 6.5 `workspace-profile` → fire-and-forget

Strict `resolveWorkspace`; null ⇒ silent no-op (UUID-wins / unique-name / ambiguous⇒no-op).
Dispatch set-profile(profile-or-null) on the workspace (normalization of
`"default"`/empty to null happens in that action's handling).

### 6.6 `workspace-label` → handleWorkspaceLabel

Inputs: `nameOrID`, `op` (`"set"|"add"|"remove"|"clear"`), `values: string[]`.

1. Strict `resolveWorkspace` or `error("no workspace matches '{nameOrID}'")`.
2. Normalize every value: trim whitespace/newlines, clamp to **64 characters**, drop
   values that normalize to empty.
3. Apply, mutating the workspace's ordered `labels: string[]` inline (so the reply shows
   the post-mutation set):

| op | empty-normalized guard | mutation | `introduced` |
|---|---|---|---|
| `set` | `error("no label value to set (use --clear to remove all labels)")` — a set whose values all normalize away must NOT silently wipe labels | dedupe (first occurrence wins, order preserved); replace the whole list | the deduped list |
| `add` | `error("no label value to add")` | append each value not already present (order preserved) | **all** normalized values (already-present ones included; harmless, see back-fill) |
| `remove` | `error("no label value to remove")` | remove every matching value | — |
| `clear` | (values ignored) | `labels = []` | — |
| other | — | `error("unknown label operation '{op}'")` | — |

4. Reply:

```json
{"ok": true, "workspace_id": "…", "workspace_name": "dev", "labels": ["wip", "client-x"]}
```

5. Effects: persist state, **plus preset back-fill** — for each `introduced` label,
   ensure a label preset exists with the default gray color. Creating a preset is a no-op
   when a preset with that name already exists, so a user's chosen color is never
   overwritten. This keeps the invariant that every applied label is a managed preset
   (visible/recolorable in Settings ▸ Labels). `remove`/`clear` never delete presets.

### 6.7 `workspace-mute` → handleWorkspaceMute

Inputs: `nameOrID`, `muted?` (bool). Request/response, unlike the fire-and-forget
`workspace-profile`: a toggle must report the state it produced, and a conductor scripting a
fan-out needs an error when the name does not resolve.

1. Strict `resolveWorkspace` or `error("no workspace matches '{nameOrID}'")` (unknown and
   ambiguous alike, the same message as `workspace-label`).
2. `next = muted ?? !workspace.muted`: an absent `muted` toggles, resolved against the live
   state here rather than in the reducer.
3. Dispatch `set-workspace-muted(next)`; persist. Re-asserting the current state succeeds and
   changes nothing.
4. Reply:

```json
{"ok": true, "workspace_id": "…", "workspace_name": "dev", "muted": true}
```

What the flag does is agent-lifecycle.md §7.6: the event handlers (§3.2 to §3.4) and the OSC
sink mark a muted workspace's `notification` / `attention-request` broadcasts `muted: true`,
and the sync hub delivers those to plugin observers only.

### 6.8 `workspace-rename` → handleWorkspaceRename

Inputs: `nameOrID`, `newName` (the decoder guarantees a non-empty string; an absent or empty
`new_name` never reaches the handler and is answered with the guard's
`workspace-rename requires new_name`). Request/response, unlike the fire-and-forget
`group-rename`: the CLI's rename exists for agents, which need to know whether the name
resolved and what the workspace is called now (issue #266). The GUI's inline rename stays on
its WS-only `rename-workspace` (id-addressed, `packages/daemon/src/ws/sync.ts`); both end in
the same reducer action.

1. Strict `resolveWorkspace`, else the §6.4 pair: `workspace name is ambiguous: {nameOrID}
   (use the id)` when a non-UUID token names 2+ workspaces, `workspace not found: {nameOrID}`
   otherwise.
2. `trimmed = newName.trim()`; empty => `error("workspace name cannot be empty")`. No length or
   character limit and no uniqueness check: the sidebar's editor has none, so a name another
   workspace already has is allowed (the resolver then reports that name as ambiguous).
3. If `trimmed` differs from the current name, dispatch `rename-workspace(id, trimmed)` (the
   reducer recomputes the slug) and persist. The same name is a successful no-op that writes
   nothing, the counterpart of the editor's "unchanged → cancel".
   A name that STARTS with an emoji gives it up as the icon, the way a Figma file or a Notion
   page does: the reducer stores `"🔥 auth refactor"` as the name `auth refactor` with the icon
   `emoji:🔥`, replacing whatever icon the workspace had (`liftLeadingIconEmoji`,
   `packages/core/src/codec/emoji.ts`). "Emoji" here is narrower than §WS-073's heuristic:
   only a cluster that DRAWS as an emoji is lifted (an emoji-presentation base such as `🔥`, a
   flag or a ZWJ family, or a base carrying `U+FE0F` such as `❤️` or `1️⃣`). The symbols Custom
   Emoji… also takes as an icon are ordinary text in a name, so `⌘K palette`, `°C sensor`,
   `£5 plan` and `→ staging` stay whole. `"🔥"` alone stays a name too, since nothing would be
   left. The same lift applies to `workspace-create`'s name (§6.2), unless that create asked
   for an `icon` of its own, which keeps the name whole, and to a group's name on
   `group-create`, `group-rename` (§7.3), the GUI's `create-group` and a `workspace-create` that
   makes its `group`.

   `keepEmoji` (wire `keep_emoji`, `--keep-emoji`; also on `workspace-create`, `group-create`,
   `group-rename` and the WS-only `rename-workspace` / `create-group-for-workspaces`) turns
   the lift off for that request: the name is stored as given and the icon is left alone. It
   is for a caller that keeps an emoji in front of a name on purpose, such as a script that
   prefixes a status, which would otherwise replace the user's icon on every rename.

   Names are looked up as typed first and then as stored (§2.1), so the name a row was made
   with keeps working: `workspace-rename "🔥 auth refactor" …` finds `auth refactor`, and
   `--group "🔥 team"` finds the `team` it made last time (echoed as `team`) rather than
   making another. A group whose stored name really is `🔥 team` is found first, and echoed
   as typed.
4. Reply, `workspace_name` being the new name AS STORED (so `auth refactor`, not `🔥 auth
   refactor`):

```json
{"ok": true, "workspace_id": "…", "workspace_name": "auth refactor", "old_name": "feat-x"}
```

The rename reaches attached windows the ordinary way, as a `workspace-upserted` event in the
next store delta; nothing here broadcasts.

### 6.9 `workspace-icon` → handleWorkspaceIcon

Inputs: `nameOrID`, `icon?` (the flat DB spelling, `"emoji:<grapheme>"` or
`"system:<symbol>"`, kept verbatim by the decoder, empty string included). Request/response,
like `workspace-rename`, and for the same reason: an agent needs to know the name resolved.
The GUI's Change Icon stays on its WS-only `set-workspace-icon` (id-addressed,
`packages/daemon/src/ws/sync.ts`), and so does the plugin SDK's `workspaces.setIcon`; all three
end in the same reducer action. This makes a workspace's icon settable from the CLI; a group's
icon is still not (§7.2).

1. Strict `resolveWorkspace`, else the §6.4 pair, as in §6.8.
2. Absent `icon` ⇒ clear. Otherwise `parseIconString`; a string that does not parse ⇒
   `error("'{icon}' is not an icon: give emoji:<emoji> or system:<symbol>")` (unlike the WS-only
   verb, which reads it as "clear"). Then `iconRefusal`, the WS-only verb's own check: an `emoji:`
   payload must be exactly one grapheme of at most 16 code points passing the §WS-073
   heuristic, else `error("'{grapheme}' is not a usable icon: give one emoji or symbol")`, or
   `error("the icon is too long: give one emoji or symbol")` past 16 code points (not echoed);
   a `system:` name over 128 characters ⇒
   `error("the symbol name is too long: at most 128 characters")`.
3. If the icon differs from the current one, dispatch `set-workspace-icon(id, icon)` and
   persist. The same icon is a successful no-op that writes nothing.
4. Reply, `icon` being the icon it has now, `null` for the letter avatar, and `old_icon` the
   icon before:

```json
{"ok": true, "workspace_id": "…", "workspace_name": "feat-x", "icon": "emoji:👩‍🍳", "old_icon": null}
```

The icon reaches attached windows as a `workspace-upserted` event in the next store delta.

### 6.10 `workspace-color` → handleWorkspaceColor

Inputs: `nameOrID`, `color?` (kept verbatim by the decoder, not run through
`parseWorkspaceColor`, which would drop an unknown color to absent). Request/response, like
`workspace-icon` (#393). The GUI's color picker stays on its WS-only `set-bulk-color`, and so
does the plugin SDK's `workspaces.setColor`. A group's color is still not settable from the
CLI.

1. Strict `resolveWorkspace`, else the §6.4 pair, as in §6.8.
2. Trim and lowercase `color`, then it must be one of the ten `WORKSPACE_COLORS`. Absent or
   blank ⇒ `error("workspace-color requires color: give one of red, orange, …, white")`;
   `none`, `default` or `clear` ⇒ `error("a workspace always has a color; give one of red,
   orange, …, white")`, since there is no "clear"; any other value ⇒
   `error("'{color}' is not a workspace color: give one of red, orange, …, white")`.
3. If the color differs from the current one, dispatch `set-workspace-color(id, color)` and
   persist. The same color is a successful no-op that writes nothing.
4. Reply, `color` being the color it has now and `old_color` the color before:

```json
{"ok": true, "workspace_id": "…", "workspace_name": "feat-x", "color": "purple", "old_color": "blue"}
```

The color reaches attached windows as a `workspace-upserted` event in the next store delta.

---

## 7. Group command handlers

### 7.1 `group-list` → handleGroupList (pure read)

Requires a reply handle. Order: group ids appearing in the sidebar's top-level order
(deduped — a corrupted order with a duplicate entry must not list a group twice), then any
groups missing from that order appended in state order (never hide a group). Member lists
follow each group's child order, skipping dangling ids, and each member is followed by its live
nested workspaces (app-state-core.md §2.9), as `{"id", "name", "parent_id", "parent_name"}`:
they belong to the group, as `workspace-list --group` and `group-delete --cascade` treat them.

```jsonc
{"ok": true, "groups": [
  {
    "id": "…", "name": "Client X",
    "workspaces": [ {"id": "…", "name": "dev"}, {"id": "…", "name": "staging"} ],
    "color": "blue",       // optional: omitted when the group has no color
    "repo": {"id": "…", "name": "app", "path": "/code/app"},   // optional: only with a default repository (§7.6)
    "create_worktree": true                                   // present exactly when `repo` is
  }
]}
```

### 7.2 `group-create` → fire-and-forget

Trim the name; whitespace-only ⇒ silent no-op (a blank group would render as empty header
chrome and be unreachable by name resolution once duplicated). Append
`{id: uuid(), name: trimmed, color?}` to groups and the top-level order, set the sidebar
scroll target to the new group header, persist. Icon is deliberately **not** settable over
the wire (UI-only affordance), except that a leading emoji in the name becomes it (§6.8)
unless the request carries `keepEmoji`.

### 7.3 `group-rename` / `group-delete` → fire-and-forget

`resolveGroup(nameOrID)`; null ⇒ silent no-op. Rename dispatches the rename action with
the new name (the reducer lifts a leading emoji into the group's icon unless the request
carries `keepEmoji`, §6.8); delete dispatches deletion with the `cascade` flag (without cascade,
children promote to top level, keeping the workspaces nested under them; with it, member
workspaces and the workspaces nested under them are deleted too, and the panes of all of them
are torn down; app-state-core.md §2.9).

### 7.4 `group-reorder` / `group-sort` → handleGroupReorder (shared)

`group-reorder` carries `explicitOrder: string[]`; `group-sort` carries
`sortBy: string` + `descending: bool`. Exactly one is set per message.

1. `resolveGroup` or `error("no group matches '{nameOrID}'")`.
2. `members` = the group's child order filtered to ids with a live workspace, **deduped**
   (a corrupted child order with duplicates must not break the sort-key table build).
3. **Explicit order**: resolve each token via `resolveGroupMember` (§2.6) —
   non-member/unknown/ambiguous → `error("'{token}' is not a workspace in group '{group.name}'")`;
   a repeated resolution → `error("workspace '{token}' listed more than once")`. Members
   omitted from the order keep their prior relative order at the **tail**.
4. **Sort**: key = lowercased `sortBy`:
   - `name` → workspace name, locale-aware case-insensitive ascending.
   - `last-activity` / `last_activity` → max of the workspace's panes'
     `lastActivityAt`, epoch-minimum when no panes.
   - `last-accessed` / `last_accessed` / `last-modified` / `last_modified` →
     workspace `lastAccessedAt`.
   - other → `error("unknown sort key '{sortBy}' (use name|last-activity|last-accessed)")`.
   Stable: ties keep prior relative order (original index tiebreak). `descending`
   inverts the **key comparison**, not the final array — so ties still keep their
   original order rather than flipping.
5. Neither given → `error("no order or sort key given")` (defensive).
6. Ids present in the stored child order whose workspace vanished are preserved at the
   tail (never drop ids from the stored order).
7. Write the new child order; reply:

```json
{"ok": true, "group_id": "…", "group_name": "Client X",
 "order": ["<uuid>", "<uuid>", "<uuid>"]}
```

`order` contains only the **live** members (the preserved dangling ids are excluded from
the reply), full UUID strings, final order. Then persist state.

### 7.5 `group-move` → fire-and-forget

Inputs: `nameOrID`, `index` (both required). Strict `resolveGroup`; null ⇒ silent no-op.
Dispatch move-group(groupID, toIndex=index), then persist.

This is the group's own slot in `topLevelOrder` (app-state-core.md §4.7): the sidebar's
group-header drag, the counterpart of §6.3 for a whole group block. The reducer removes the
header entry then inserts it at `toIndex`, so the index is read against the POST-move order,
which is exactly what the sidebar's `groupCommit` derives; a `toIndex` equal to the current
one, or outside `0 ..< topLevelOrder.count`, leaves state untouched (and therefore broadcasts
nothing, so a stale drag springs back rather than landing somewhere arbitrary). Members ride
along with the header: only the group's entry lives in the top-level order.

### 7.6 `group-set-repo` → handleGroupSetRepo (request/response)

Inputs: `nameOrID` (required), `repo?` (a path), `repoID?` (a registry row), `clear` (bool),
`createWorktree?` (bool). The decoder has already refused more than one of `repo` / `repoID` /
`clear`, `clear` with `createWorktree: true`, and a request with none of them. app-state-core.md §5.5 has the model.

1. Strict `resolveGroup` or `error("no group matches '{nameOrID}'")`.
2. `clear` → dispatch set-group-repo(id, repoID: null) (the switch goes off with it), persist,
   reply.
3. `repoID` → the registry row, or `error("no repo matches '{repoID}'")`; taken as is (no git
   work), promoted out of auto-discovered status, dispatch set-group-repo(id, repoID,
   createWorktree?), persist, reply. This is what the GUI's repository sheet sends for a registry row.
4. No `repo` (the switch alone) → a group with no repository and `createWorktree: true` →
   `error("group '{name}' has no repository to create worktrees from: set one first (kelpi group set-repo <group> <path>)")`;
   else dispatch set-group-repo(id, its current repoID, createWorktree), persist, reply.
5. `repo` → **asynchronously** resolve it exactly as §6.2 (d) step 2 does (registering or
   promoting the repo; `error("{path} is not inside a git repository")` otherwise). If the
   group was deleted meanwhile → `error("no group matches '{nameOrID}'")` (a registration
   that already landed is kept and persisted). Else dispatch set-group-repo(id, repoID,
   createWorktree?) (absent keeps the switch), persist, reply.

Reply (the group's state after the change):

```json
{"ok": true, "group_id": "…", "group_name": "Client X",
 "repo": {"id": "…", "name": "app", "path": "/code/app"}, "create_worktree": true}
```

`repo` is null when the group has none. The reducer keeps the invariants on its own as well:
a `repoID` the registry does not hold is refused, and `createWorktree` is never true without
a repo. `remove-repo` (Settings ▸ Repositories) clears every group's repo that pointed at it.
The GUI reaches the same handler: the group repository sheet's Save sends this verb over the
WS (a Choose Folder… path is registered here), and the New Group sheet instead passes
`repo_id` / `create_worktree` on the WS-only `create-group-for-workspaces`, so a group is
created with its repository in one change (that verb promotes an auto-discovered row too). A
repository any group references is skipped by the auto-unlink GC (§GIT-081).

---

## 8. File & layout commands (all fire-and-forget)

### 8.1 `open` → openFile(path, paneID?, reuse)

The CLI's `kelpi open`/`kelpi md` document route. **Pane type by extension (issue #324):** a
`path` ending in `.csv` or `.tsv` (case-insensitive, `isCsvPath`) opens a csv table pane
([csv-pane.md](csv-pane.md)) through the same `open-markdown-pane` action with
`paneType: 'csv'`, so everything below (reuse, split placement, background, focus, sync-group
refresh) applies unchanged. An image path (`isImagePath`, case-insensitive) opens an image pane
the same way with `paneType: 'image'` ([content-panes.md](content-panes.md) §12). Any other path
opens a markdown pane. `as: "markdown"` (sent by
`kelpi md`) skips the extension check and always opens markdown. If `paneID` is set and some workspace's
`panes` contain it: open the markdown file in that workspace, reusing the caller's pane
(converting it in place) when `reuse` is true, else opening a new markdown pane split beside
the caller (`sourcePaneID = paneID`). Issue #295: the open is a **background** open unless the
message carries `focus: true`. Only a focusing open focuses the caller first and leaves the
new pane focused (the window's ⌘O, Finder's Open With and a dropped file send `focus: true`;
the CLI only with `--focus`). A background `reuse` still swaps the caller for the preview in
its slot, and focus stays where it was unless the caller was the focused pane, in which case
the preview inherits the focus (focus cannot stay on a parked pane). Otherwise fall back to the active workspace (no reuse); with no active
workspace, drop. Afterwards refresh the workspace's sync group (`--here` parks a shell,
which changes the broadcast group) (`handlers/app/files.ts:90`).

A relative `path` is resolved before the open (`resolveAgainstPane`, `files.ts:54`,
§CONT-130/131): it is joined onto the originating pane's working directory, else onto the
target workspace's focused pane's; absolute and `~`-prefixed paths are left exactly as they
came. The `kelpi` CLI absolutises before it sends, so this chain only affects raw socket
clients and the shell's `open-file` forward, which would otherwise resolve against the
daemon's own cwd.

#### 8.1.1 `open` from a paired device

Who may open what, by the session the `open` arrives on:

| Caller | Session | What it may open |
|---|---|---|
| The Mac's windows (⌘O, a drop, a markdown link), the browser with the owner token | WebSocket, owner token | Any path, as above. Unchanged. |
| The `kelpi` CLI (`kelpi open`, `kelpi md`), agents' hooks, the shell's Finder forward | Control socket (same user on the same machine) | Any path, as above. Unchanged. |
| A plugin's command API (`command`) | WebSocket, the plugin's internal session | Any path, as above: plugins are fully trusted code with the daemon account's access (plugins.md, Execution and recovery), and their `files.read` already reads any path. Unchanged. |
| A paired device: the phone's "Open on the Mac", a phone's tap on a picture in a markdown pane, and any window or browser that connected with a token minted by pairing (`kelpid pair`, Settings ▸ Remote) | WebSocket, a paired-device token (`kd_…`) | Only what the phone's file viewer could open (§15.9): the rules below. |

A paired device's `open` is checked in `ws/sync.ts` (`pairedOpen`) before it reaches the
handler above, by `TranscriptChannel.checkOpen` (`transcripts/service.ts`) over the viewer's own
rules (`checkOpenFile`, `transcripts/file-rules.ts`). Before this check (Kelpi 0.4.0 and earlier)
a paired device could open any path on the Mac beside any pane, and then read it through the
`content-*` verbs, since the pane it opened is an ordinary pane in the layout.

1. **Routed as the handler routes it** (`resolveOpenTarget`, `handlers/app/files.ts`): the
   caller's pane when `pane_id` names a visible one, else the active workspace. The pane it is
   **judged by** is that caller pane, else the workspace's focused pane. A relative `path` (a
   markdown pane's `![](map.png)`) is joined onto that pane's folder exactly as above, and the
   result is what is checked; a `~` path or one with nowhere to resolve against stays relative
   and is refused by rule 2. With no workspace to open it in, the handler drops it as it drops
   everyone's, and the reply is the usual `{ok: true}`.
2. **Plain.** Absolute with no `.`, `..` or empty segment and no NUL (`bad-request`, `"open: path
   must be a plain absolute path, with no . or .. in it"`). A `..` in a relative path is resolved
   by the join in rule 1 and the result is judged like any other path, so it can climb only as far
   as the roots below allow.
3. **Not a secret** as named: §15.9's list (`not-allowed`, `"Kelpi does not open <name> from a
   paired device: <why>."`).
4. **Named or inside.** The judging pane's session named it (§15.9 rule 3: a Read, Write or Edit
   path, a Codex file change or image view) in the thread the request names (`thread`, `"main"` by
   default, or a subagent's id; anything else is `bad-request`, `"open: thread must be 'main' or a
   subagent id"`), or its real path lies inside one of that pane's workspace roots (the
   workspace's repositories and worktrees and the pane's working directory, links resolved, never
   `/` or the home folder itself). A pane with no agent or no transcript names nothing, so only
   the roots count. Otherwise `not-allowed`, `"<name> is not a file this session named or one in
   its workspace."`, said before the disk is asked whether the file exists.
5. **Not a secret** as resolved, so a link cannot launder one.
6. **A regular file** after links, not followed again (`no-file`: `"<name> is not there any
   more."`, `"<name> is not a regular file."`).

There is no size cap and no sniffing: the Mac's own pane shows the file, so a file too large or
not text enough for the phone still opens on the Mac, which is what the viewer tells the person to
do. **One exception to rule 3:** the image viewer's copy of a transcript's picture
(`transcript-images/<sha256>.<png|jpg|gif|webp>` beside the database, §15.9) sits in Kelpi's own
data folder, which the secret list refuses; exactly such a copy, a regular file and not a link
(`ViewerPanes.isCachedPicture`), is allowed, so "Open on the Mac" from an image viewer works.

Allowed, the message is dispatched as sent with `path` set to the **real path** that was checked,
so the Mac opens the file that was judged (a link swapped afterwards does not change it), and the
reply is `{ok: true}` as for any fire-and-forget verb. Refused, nothing is dispatched and the reply
is `{ok: false, error, code}` in §15.2's codes (`bad-request`, `not-allowed`, `no-file`; `failed`
for a daemon composed without the transcript service, `"opening files on this host is not
available to a paired device"`, or a check that threw). A session that closes while its open is
being checked opens nothing.

What the check does not do: the pane the Mac opens is an ordinary pane that reads its file by path
each time, as every markdown, csv and image pane does, so the check holds at the moment of
opening. The trust model is §15.9's: a paired device already holds the owner's shells, so this is
defence in depth that keeps a phone, or a lost one before it is revoked, from putting a credential
on screen through `open`.

Tests: `ws/paired-open.test.ts` (each rule, the owner's and a plugin's sessions unchanged),
`transcripts/file-rules.test.ts` (`checkOpenFile`), and
`packages/client/src/phone/viewer/viewer-host.daemon.test.ts` (a paired phone's "Open on the Mac"
against a booted daemon).

### 8.2 `diff` → openDiff(repoPath, targetPath?, paneID?, focus?)

Same routing shape: with a known `paneID`, open the diff pane in its workspace, split beside
it (`sourcePaneID = paneID`); else the active workspace, splitting its focused pane. Issue
#298: like `open`, the diff is a **background** open unless the message carries `focus: true`;
only a focusing diff focuses the caller first and leaves the diff pane focused (the window's
Open Diff action and the inspector send `true`; the CLI only with `--focus`). `repoPath` is the repo to diff, `targetPath` the
optional path scope. Never reuses a pane. Both `repo_path` and `target_path` go through the
same relative-path resolution as `open` (`files.ts:100`), and the sync group is refreshed
afterwards (`files.ts:120`).

#### 8.2.1 `diff` from a paired device

The diff pane runs `git diff --no-color [-- <scope>]` in `repoPath` and shows the result to
every client, so before this check (Kelpi 0.4.4 and earlier) a paired device could have git list
the uncommitted changes of any checkout on the Mac, and any tracked file in one by naming it as
the scope (pathspec magic and wildcards included), and read them in the pane. Who is judged
follows §8.1.1's table: the owner's windows, the control socket's callers and a plugin's session
are unchanged; a paired device (`kd_…`) is checked in `ws/sync.ts` (`pairedDiff`) by
`TranscriptChannel.checkDiff` (`transcripts/service.ts`) over `checkDiffTarget`
(`transcripts/file-rules.ts`), the rules `open` has, for a folder:

1. **Routed as the handler routes it** (`resolveDiffTarget`, `handlers/app/files.ts`), judged by
   the caller's pane, else the workspace's focused pane; both paths are resolved against that
   pane first. The phone's Diff names the pane on screen (`pane_id`), so its workspace takes the
   pane and its folder is a root.
2. **The folder.** A plain absolute path (`bad-request`, `"diff: repo_path must be a plain
   absolute path, with no . or .. in it"`), not a secret folder as named (§15.9's list with
   every segment read as a folder, so `.aws`, `.ssh`, the agent and Kelpi folders are refused
   themselves and not only what is in them; `not-allowed`, `"Kelpi does not diff <name> from a
   paired device: <why>."`), at or inside one of the judging pane's workspace roots after links
   (`not-allowed`, `"<name> is not a folder in this workspace."`, said before the disk is asked
   whether it exists), not a secret folder as resolved, and a folder (`bad-request`, `"diff:
   <name> is not a folder."`). Nothing counts as "named by the session" here.
3. **The scope**, when one is sent: a plain path with no segment opening with `:` (pathspec
   magic) and no `*`, `?`, `[` or `\` (`bad-request`, `"diff: target_path must be a plain path,
   with no . or .., pathspec magic or wildcards in it"`), not a secret as a file or as a folder,
   as named and as resolved, and inside the workspace (`not-allowed`, `"<name> is not in this
   workspace."`). A file that is gone is still a scope, since its deletion is the diff: it is
   judged by its nearest folder that is not gone.
4. **No scope.** `git diff` lists the whole repository it finds from the folder, which can
   begin above the workspace (a workspace in one package of a larger checkout, or a home
   folder that is itself a checkout). When the nearest folder upwards holding `.git` is not at
   or inside a root, the diff is scoped to the folder asked for, so no change outside the
   workspace is listed.

Allowed, the message is dispatched with `repo_path` set to the real folder and `target_path` to
the scope the check settled on, and the reply is `{ok: true}`. Refused, nothing is dispatched and
the reply is `{ok: false, error, code}` (`failed`, `"diffs on this host are not available to a
paired device"`, when the daemon has no transcript service).

What the check does not do: a whole-repository diff inside the workspace lists every change to a
tracked file, a tracked `.env` included; the file list is git's, not this check's. The trust model
is §15.9's: a paired device already holds the owner's shells, so these rules keep the phone's own
surfaces from reaching outside the workspace, not a determined holder of a paired device.

Tests: `ws/paired-diff.test.ts` (each rule, the owner's and a plugin's sessions unchanged) and
`transcripts/file-rules.test.ts` (`checkDiffTarget`).

### 8.3 `layout-cycle` → layoutCycle(paneID)

Workspace containing the pane (visible panes only); drop if none. Dispatch
cycle-predefined-layout on that workspace, naming the pane, so it lays out the caller's own
tab: a caller in a background tab rearranges that tab and leaves the user's tab on screen
(workspace-feature.md §12.3). The tab needs two or more panes, as the workspace once did.

### 8.4 `layout-select` → layoutSelect(paneID, name)

Same workspace lookup, **and** `name` must be a valid predefined layout raw value:
`even-horizontal | even-vertical | main-horizontal | main-vertical | tiled` — otherwise
silently drop. Dispatch select-layout, naming the pane, so it too lays out the caller's tab.

---

## 9. Graft handlers (`graft-start` / `graft-stop` / `graft-status`)

Graft mirrors a worktree's changes onto its parent repo checkout via a background sync
service. Sessions are keyed by **association id** (the workspace↔repo association's UUID).
Handlers: `packages/daemon/src/handlers/app/graft.ts`.

Every `ok:false` reply from the three verbs also carries a machine-readable `error_kind`
(scope failures use `"scope"`, engine failures `graftErrorKind(err)`), and a partial start
adds `partial_error_kind` (`graft.ts:8`). These fields are additive: the CLI ignores them,
so future clients can branch on them without parsing prose.

### 9.1 Scope resolution — `resolveGraftAssociations(workspaceFilter, repoFilter, paneID)`

```
if workspaceFilter != null:
  wsID = staticResolveWorkspace(workspaceFilter)      // LENIENT resolver (§2.3)
  if none -> failure("workspace not found: {workspaceFilter}")
  scope = [that workspace]
else if paneID != null:
  ws = workspaceContainingPane(paneID)                // parked panes included
  if none -> failure("no workspace contains the requesting pane")
  scope = [ws]
else if repoFilter != null:
  scope = ALL workspaces
else:
  failure("graft requires --workspace, --repo, or KELPI_PANE_ID")   // graft.ts:41

results = []
for ws in scope, for assoc in ws.repoAssociations:
  if repoFilter != null:
    match = assoc.worktreePath == repoFilter
         or lastPathComponent(assoc.worktreePath) == repoFilter
         or repoRegistry[assoc.repoID].name == repoFilter
    if !match: continue
  results.append(assoc)

if results empty -> failure("no repo associations matched the requested scope")
```

### 9.2 `graft-start`

Resolve scope; failure → `{ok:false,error}`. Then asynchronously, for each association in
order, ask the graft service to start a session. Collect successes as

```json
{"association_id": "…", "worktree_path": "/…", "branch": "feature-x", "parent_repo_root": "/…"}
```

Reply:
- all failed → `{"ok": false, "error": "<last error's description>", "error_kind": …}`
  (fallback `"graft start failed"` if no error text) (`graft.ts:144`);
- partial → `{"ok": true, "started": [...], "partial_error": "<last error>", "partial_error_kind": …}`;
- all succeeded → `{"ok": true, "started": [...]}`.

### 9.3 `graft-stop`

Resolve scope, with one deliberate tolerance: a resolution **failure is non-fatal iff
`repoFilter != null && workspaceFilter == null`** — the session's owning association may
have been deleted with its workspace (issue #231) and only the service still knows it. All
other failures (no scope at all, unknown workspace) reply `{ok:false,error}` immediately.

Then asynchronously, against the **service's** live sessions (never the reducer mirror —
they can diverge, and a mirror-lost session must still be stoppable):

```
targetIDs = active sessions whose id ∈ resolved association ids
if repoFilter != null:
  // Orphan fallback: match remaining sessions by path.
  for session in active where session.id ∉ targetIDs:
    candidates = [ session.worktreePath, lastPathComponent(worktreePath),
                   session.parentRepoRoot, lastPathComponent(parentRepoRoot) ]
    if candidates contains repoFilter
       or candidates contains canonicalize(repoFilter):
         // canonicalize = expand ~, standardize, resolve symlinks (/tmp -> /private/tmp)
      targetIDs.append(session.id)

if targetIDs empty: reply {"ok": true, "stopped": []}    // NOT an error
else:
  stop each; collect successes (uuid strings) and failures {"association_id", "error", "error_kind"}
  reply {"ok": <failures empty>, "stopped": [...], "failed": [...]?}   // "failed" only when non-empty
```

A partial or full stop failure additionally carries a top-level summary `error` (the single
failure's text, or `"N graft sessions failed to stop: <errors joined by '; '>"`) plus
`error_kind` from the first failure (`graft.ts:247`). The shipped CLI runs its generic
envelope check first and would otherwise print "unknown error" without ever rendering the
`failed` list; `failed` stays for clients that do render it.

### 9.4 `graft-status`

No scoping. Reports the **service's** sessions (source of truth; a mirror-lost session
must still show up so "already active" rejections are explainable):

```jsonc
{"ok": true, "sessions": [
  {
    "association_id": "…",
    "worktree_path": "/…",
    "parent_repo_root": "/…",
    "branch": "feature-x",
    "status": "watching",            // starting|watching|syncing|error
    "error": "…",                    // only when status == "error"
    "stash_ref": "stash@{0}",        // optional
    "last_sync": "2026-08-18T02:00:00Z",  // optional, ISO 8601
    "stop_incomplete": true          // only when a stop failed on the index lock (#342)
  }
]}
```

---

## 10. `ping`

Always succeeds:

```json
{"ok": true, "version": "0.32.0", "build": "123", "pid": 48213}
```

`version`/`build` from the daemon's version metadata (`"unknown"` fallback); `pid` is the
server process id (used by `kelpi doctor` to triage stale socket files and CLI/app drift).

The reply carries further additive blocks (`packages/daemon/src/handlers/app/ping.ts:33`),
read by `kelpid status` and `kelpi doctor`:

- `protocol`: the wire protocol version.
- `tcp {requested, host, bound?, error?}`: present when a TCP listener was configured; a
  daemon whose `tcp-port` never bound still answers on the Unix socket, and this block is
  where that stops being invisible (§SET-021 / §AGNT-005).
- `compat {path, error}`: present when the shared compatibility socket could not be bound
  (for example because another Kelpi owns it).
- `pane_route`: the `KELPI_SOCKET` value injected into panes (beside `KELPI_SOCKET_SECRET`: the
  route asks for the control secret first, wire-protocol.md §1.3).
- `http {host, port}`: the live, kernel-reported primary HTTP/WS bind, used to verify tailnet
  forwarding. Absent before bind or on older daemons; absence never implies IPv4 loopback.
- `persistence {ok, degraded, path, failed_saves, last_save_at, error?, errno?, phase?}`:
  the persistence layer's health.
- `terminals {live, agents, running, waiting}`: panes (visible or parked) with a live PTY, how
  many of them carry an agent session or status, and how many of those are running or waiting
  for input. `kelpid stop` reads it to say what a stop would end before it asks (#311).

---

## 11. `socketSubscriberDisconnected(replyID)`

There is no synthetic message and nothing is dispatched. Disconnect is a callback on the
reply handle: `onDisconnect(cb)` registers a callback, and when the peer vanishes the
transport calls the handle's `peerGone()`, which fires every registered callback exactly
once (`packages/daemon/src/control/reply.ts:48`, `:92`); registering on a handle that is
already dead runs the callback immediately. A streaming handler (today only
`web-console --follow`) sends the drain as line 1, keeps the handle open, and does
`reply.onDisconnect(unsubscribe)` so its console subscriber slot is released when the
client hangs up; when the pane closes the service's `end` callback closes the handle
instead (`packages/daemon/src/webpane/handlers.ts:470`). Ordinary request/response
handlers register nothing and pay nothing.

---

## 12. Web-pane verbs (delegated)

The following commands flow through this same dispatch point but are handled by the
web-pane subsystem (see its spec): `web-open`, `web-navigate`, `web-url`, `web-back`,
`web-forward`, `web-reload`, `web-capture`, `web-tabs`, `web-tab-new`, `web-tab-close`,
`web-tab-select`, `web-console` (the only streaming command), `web-inspect`,
`web-inspect-result`, `web-private`, `web-cookies-list`, `web-cookies-clear`,
`web-cookies-delete`, `web-click`, `web-type`, `web-q-text`, `web-q-attr`, `web-q-count`,
`web-q-exists`, `web-q-dom`, `web-wait`, `web-select`, `web-scroll`, `web-hover`, `web-key`,
`web-exec` (handler table in `packages/daemon/src/webpane/handlers.ts`). `web-tab-new` with
`focus: true` (issue #298: ⌘T, the tab strip's "+", `kelpi web tab-new --focus`) dispatches
`focus-pane` for its pane BEFORE `web-tab-open`, so the pane wears the ring when the tab
arrives and the client's WEB-002 rule may hand a blank tab's URL bar the caret; without it the
workspace's focus is untouched. All of them (except
`web-open`, which takes only `paneID`/`url`/`isPrivate`) scope their target via the tuple
`{paneID?, target?, workspaceFilter?}` with resolution semantics analogous to
`resolvePaneTarget` but restricted to web panes.

---

## 13. `running-list` → handleRunningList (pure read)

Handled by the running-services subsystem (`packages/daemon/src/running/handlers.ts`; the scan
and attribution are docs/running-services.md). Request/response, explicit chain, so it needs no
pane. It dispatches nothing and writes nothing.

Inputs: `paneID?`, `workspaceFilter?`, `scope?`, `all` (default false). Validation reads the
store as it is, and every refusal is sent before any scan starts:

1. `scope` set and not `"current"` ⇒ `error("unknown scope: {scope}")`. Unlike `pane-list`
   (§4.12), `"all"` is not a scope here: `all` is its own flag.
2. `scope == "current"`:
   - with `workspaceFilter` ⇒ `error("workspace and --current are mutually exclusive")`;
   - `paneID` absent, or in no workspace's `panes` or `parkedPanes` ⇒
     `error("no workspace contains the requesting pane")` (unlike `pane-list`, a parked pane
     counts: the scanner attributes parked panes' processes too);
   - otherwise that workspace.
3. `workspaceFilter` set: strict `resolveWorkspace`, else the §6.4 pair, as in §6.8.
4. Neither: no workspace.

Then `await deps.running.scan()` and filter the services:

- a workspace from step 2 or 3: every service whose `workspaceID` is that workspace's id,
  whatever its category, so an agent's own port in that workspace is included; `all` is
  ignored;
- no workspace, `all` false: categories `workspace` and `unattached` only;
- no workspace, `all` true: every service (`outside` and `agent` too).

Reply, the services in the scanner's order (category, then workspace in sidebar order, then
oldest first):

```json
{"ok": true, "services": [ … ], "scanned_at": "2026-11-15T09:40:00Z", "warnings": ["docker: timed out"]}
```

Each entry is a `RunningServiceEntry` (`packages/protocol/src/replies/types.ts`) built by
`toWireService`: `workspace_id`, `pane_id` and `directory_workspace_id` go out as uppercase
UUIDs, `started_at` and `scanned_at` as ISO 8601 UTC at whole seconds, and an absent value as
`null`. Field meanings are in wire-protocol.md §6.11.

The scanner (`deps.running`, a `createRunningScanner` built in `boot/compose.ts`) shares a scan
in flight between concurrent requests and reuses an answer for 1.5 s
(`RUNNING_SCAN_CACHE_MS`). A probe that cannot run becomes a `warnings` entry and the reply
stays `ok: true`; only a scan that throws is `error("running-list failed: {message}")`. A
handler table built without a scanner (tests) gets `INERT_RUNNING_SCANNER`, which finds
nothing.

### 13.1 `running-stop` → handleRunningStop

Also `packages/daemon/src/running/handlers.ts`, with the stop itself in `running/stop.ts`
(docs/running-services.md §6). Request/response, explicit chain. Over the WebSocket, a
paired-device session's request is marked `paired` (`ws/sync.ts`), and the stopper refuses it
any service started outside Kelpi (`OWNER_ONLY`); what belongs to a workspace or a deleted
worktree it may stop.

The handler builds the call's context (`running/stop-call.ts`): every pane's shell pid
(`deps.panePid`, visible and parked panes), the terminal host pids (`ctx.terminalHosts`, current
and draining), and a Ctrl-C that writes `ctrl-c` through `ctx.input.sendNamedKey` when
`ctx.pty.has(pane)`. Then `await deps.runningStop.stop({ ids | port, member, force, confirmed,
waitMs })`:

- a refused request is `error(<message>)` with `code` (`AMBIGUOUS_PORT` adds `candidates`,
  `PORT_NOT_FOUND`, `SCAN_INCOMPLETE`);
- otherwise `ok` with `results`, one per service in request order, each refused one carrying
  `error` and `code` (wire-protocol.md §6.11.1).

A throw is `error("running-stop failed: {message}")`. A table built without a stopper gets
`INERT_RUNNING_STOPPER`, which answers every id `NOT_FOUND`.

`workspace-delete` with `stop_services` (§6 of running-services.md, D3) runs every guard, then
`await deps.running.scan()` and runs again from the top with the ids of the services whose
`workspaceID` is one of the doomed workspaces (agents' own ports aside), so a delete refused on
the fresh state stops nothing. After the dispatch it calls `deps.runningStop.stop({ ids,
confirmed: true, waitMs: 0 })` without awaiting it, and the reply carries `stopping_services`.

---

## 14. Quick reference: reply payloads

| Command | Success payload keys (beyond `ok:true`) |
|---|---|
| pane-split / pane-create | `pane_id` (new pane), `workspace_id`, `workspace_name`, `label?` |
| pane-close | `pane_id`, `workspace_id`, `workspace_name`, `label?` |
| pane-name | `pane_id`, `workspace_id`, `workspace_name`, `label?` (omitted when cleared) |
| pane-send | `pane_id`, `workspace_id`, `workspace_name`, `bare`, `revision?` (with `if_revision`), `label?` |
| pane-send-key | `pane_id`, `workspace_id`, `workspace_name`, `key` (normalized), `revision?` (with `if_revision`), `label?` |
| pane-capture | `pane_id`, `workspace_id`, `workspace_name`, `text`, `revision`, `cursor` (`{row, col}`), `alt_screen`, `settled?` (with `settle_ms`), `label?` |
| pane-resize | `pane_id`, `workspace_id`, `workspace_name`, `split_path`, `ratio`, `target_share`, `label?` |
| pane-font-size | `pane_id`, `workspace_id`, `workspace_name`, `font_size` (number, or `null` after a reset), `label?` |
| pane-clear | `pane_id`, `workspace_id`, `workspace_name`, `cleared` (bool), `reason?` (`"alternate-screen"` or `"no-terminal"` when not cleared), `label?` |
| pane-move-adjacent | `pane_id`, `anchor_id`, `zone`, `workspace_id`, `workspace_name`, `label?` |
| pane-list | `panes: [...]` |
| pane-sync / pane-sync-exclude | `workspace_id`, `workspace_name`, `active`, `synced_pane_ids`, `excluded` |
| workspace-list | `workspaces: [...]` |
| workspace-create | `workspace_id`, `workspace_name`, `muted`, `icon?`, `group?`, `parent_id?`, `parent_name?` (+ `worktree_path`, `branch` on the worktree path) |
| workspace-nest | `workspace_id`, `workspace_name`, `parent_id`, `parent_name`, `index` |
| workspace-delete | `workspace_id`, `workspace_name`, `path?`, `deleted_children?`, `stopping_services?` (with `stop_services`) (failure may add `active_agents`, `running`, `waiting`, `inactive`) |
| workspace-label | `workspace_id`, `workspace_name`, `labels` |
| workspace-mute | `workspace_id`, `workspace_name`, `muted` |
| workspace-rename | `workspace_id`, `workspace_name` (the new name), `old_name` |
| workspace-icon | `workspace_id`, `workspace_name`, `icon` (`null` when cleared), `old_icon` |
| workspace-color | `workspace_id`, `workspace_name`, `color`, `old_color` |
| group-list | `groups: [...]` |
| group-reorder / group-sort | `group_id`, `group_name`, `order` |
| graft-start | `started: [...]`, `partial_error?`, `partial_error_kind?` (failures add `error_kind`) |
| graft-stop | `stopped: [...]`, `failed?: [...]` (`ok` false only when a stop failed; then also `error`, `error_kind`) |
| graft-status | `sessions: [...]` |
| ping | `version`, `build`, `pid`, `protocol`, `tcp?`, `compat?`, `pane_route?`, `http?`, `terminals`, `persistence?` |
| running-list | `services: [...]`, `scanned_at`, `warnings` (strings; empty when every probe ran) |
| running-stop | `results: [...]` (one per service; a refused one has `error` and `code`) |
| permission-request | `behavior` (`allow`, `deny` or `abstain`), `message?` (deny only), `provider?` |

Fire-and-forget (no reply ever): agent lifecycle events, `pane-move` (directional),
`pane-move-to-workspace`, `workspace-move`, `workspace-profile`, `group-create`,
`group-rename`, `group-delete`, `group-move`, `open`, `diff`, `layout-cycle`,
`layout-select`. Over the WebSocket every one of them is acknowledged `{ok: true}`, and a paired
device's `open` or `diff` may instead be refused `{ok: false, error, code}` (§8.1.1, §8.2.1).

---

## 15. Transcript verbs (WebSocket only, phone Chat)

The phone's Chat view reads an agent pane's own transcript (Claude Code's session file,
Codex's rollout) as normalised chat items (`docs/chat-transcripts.md`). Four verbs and two
events carry it, and a fifth verb with two of its own (`transcript-file`, `viewer-seen`,
`viewer-close`, §15.9 and §15.10) opens the files it names, on the client WebSocket only, like
the `content-*` and `csv-*` verbs; the phone's composer writes the files it attaches with one more
(`upload-file`, §15.7a), WebSocket only as well: the
control socket's vocabulary (wire-protocol.md) is unchanged, the CLI needs nothing new, and
they are matched before the wire decode, so `kelpi` could not send them if it tried.
Implementation: `packages/daemon/src/transcripts/service.ts` (`follower.ts`, `threads.ts`,
`item-index.ts`) behind `ws/sync.ts` `transcriptCommand`; the shapes, decoders, error codes and
limits are `packages/protocol/src/transcript.ts`.

They answer through `command-reply` like every WS command:

```json
{"type":"command","id":"c1","payload":{"command":"transcript-window","pane_id":"1B4E…"}}
{"type":"command-reply","id":"c1","reply":{"ok":true,"pane_id":"1B4E…","thread":"main","agent":"claude","title":"Label the paddocks","items":[…],"older":"16777220:9182:1733400000000@1048576","newer":"16777220:9182:1733400000000@2104877","pending":null}}
```

### 15.1 Who may call them

- **A session that authenticated with the owner's token or a live paired device's.** The asset
  credential (`sha256(token)`, which travels in image URLs) is not a WebSocket token: a hello
  that presents it is `rejected` `unauthorized` like any wrong token, so transcript text is
  never reachable with it.
- **Never a plugin's session.** A plugin view's commands run on an internal session with a
  lease; there every verb answers `{ok: false, error: "transcripts are not available to
  plugins", code: "not-allowed"}` (`viewer-*`: `"file viewers are not available to plugins"`).
  The verbs are also left out of the plugin operation hooks (`supported` in `ws/sync.ts`),
  because a hook sees a verb's reply, and so is a `content-*` or `csv-*` verb that names a viewer
  pane (§15.10).
- **A revoked device stops at once.** `revalidateSessions` cuts the session (`rejected`
  `revoked`), and closing a session closes every follow it held.
- A daemon composed without the service answers `{ok: false, error: "transcripts are not
  available", code: "failed"}`; a daemon older than the verbs answers `unknown command`, which a
  phone reads as "Terminal only".

### 15.2 Shared fields and refusals

Every verb names `pane_id` and optionally `thread`. Neither is ever a path:

- `pane_id`: a pane id. Missing, empty, over 128 characters or containing `/`, `\` or NUL is
  `bad-request` (`"<verb> requires pane_id"`, `"<verb>: pane_id is not a pane id"`).
- `thread`: `"main"` (the default) or a subagent's id, `^[A-Za-z0-9_-]{1,64}$`; anything else
  is `bad-request` (`"<verb>: thread must be 'main' or a subagent id"`). The daemon finds a
  thread's file beside the main transcript (`transcripts/threads.ts`): Claude Code's
  `<session>/subagents/agent-<id>.jsonl`, checked like a hook's path (inside that folder after
  symlinks, named for the thread, a regular file opened without following a link, its first
  record that agent's); a Codex rollout found by its id under the profile's `sessions` folder
  whose `session_meta` names this pane's session as its root or parent (an older child names its
  parent only in `source.subagent.thread_spawn.parent_thread_id`, which counts the same). A
  Claude subagent still running has no agent id in the parent's file yet, so its thread may also
  be the parent's Agent call id (`toolu_…`): the `agent-<id>.meta.json` files of that session's
  `subagents` folder whose `toolUseId` names the call give the agent id (64 KiB each at most, the
  listing cached by the folder's mtime), and that agent's file is then checked as above.

The file is always the pane's `agentTranscriptPath`, re-checked by the locator on every call
(agent-lifecycle.md §1.5) and then opened with `O_NOFOLLOW | O_NONBLOCK` and compared by device
and inode to what was checked. A pane that is gone, is not running an agent or has no transcript
(yet) answers `no-transcript`: `"pane not found: <id>"`, `"pane '<id>' is not running an
agent"`, `"pane '<id>' has no transcript yet"`, `"pane '<id>' has no subagent '<thread>'"`, or
`"the transcript of pane '<id>' changed while it was opened; try again"`.

Every refusal is `{ok: false, error: <sentence>, code: <code>}`, the codes being
`TRANSCRIPT_ERROR_CODES`: `bad-request`, `not-allowed`, `no-transcript`, `bad-cursor`,
`replaced`, `stale`, `unknown-item`, `no-detail`, `too-many`, `no-file`, `too-large`, `closed`,
`failed` (the three before `failed` are `transcript-file`'s and `viewer-seen`'s, §15.9 and
§15.10). A client acts on the code and may show the sentence. A paired device's `open` (§8.1.1)
refuses in the same style and codes (`bad-request`, `not-allowed`, `no-file`, `failed`).

**Cursors** (`before`, `after`, `older`, `newer`) are opaque strings the daemon wrote, at most
128 characters: `<dev>:<inode>:<birth ms>@<byte offset>`. One that does not parse or is not at
a line start is `bad-cursor` (`"before is not a cursor of this transcript"`, `"after is not a
cursor of this transcript"`); one that names another file, or an offset the file no longer has,
is `replaced` (`"the cursor names another transcript file; take a fresh window"`).

### 15.3 `transcript-window`

Inputs: `pane_id`, `thread?`, `before?` (a window's `older`), `limit?` (turns, a whole number of
1 or more, default 2, clamped to 20; `"transcript-window: limit must be a whole number of
turns, 1 or more"` otherwise).

Reply: `{ok, pane_id, thread, agent, title, items, older, newer, pending}`. `items` are the
newest `limit` turns (or those before `before`), newest last, at most 200 items and at most
16 MB of file scanned; `older` pages back (null at the file's start); `newer` is where a follow
starts. `title` is the session's title (Claude's `ai-title`), else null. `pending` is the tool
item the file shows as the agent's newest unanswered call, at the live edge only; a call is
written before its permission prompt, so the client shows it as awaiting permission only while
the pane's `status` is `waitingForInput`. The daemon does not rewrite the item's `status`.

### 15.4 `transcript-follow` and `transcript-unfollow`

`transcript-follow` inputs: `pane_id`, `thread?`, `after` (required: a window's `newer`, or the
last event's; `"transcript-follow requires after (a window's newer)"`).

Reply: `{ok, pane_id, thread, items, removed, newer, pending}`: every item new or changed since
`after` (an item whose id the client holds replaces it), the ids removed since (a queued message
withdrawn or taken), and the cursor the events continue from. Only after this reply does the
connection receive the events below for that pane and thread, each read exactly once. Refusals
beyond §15.2: `stale` (`"the cursor is too far behind to catch up from; take a fresh window"`)
when more than 16 MB of transcript lies between `after` and what the daemon's reader holds;
`too-many` (`"a connection follows at most 32 transcripts"`); `failed` (`"the follow was
cancelled"`) when the same connection followed the same pane again, or closed, while this one
was starting. Following a pane and thread the connection already follows replaces that follow.

`transcript-unfollow` inputs: `pane_id`, `thread?`. Reply: `{ok, pane_id, thread}`, always; the
events stop. Closing the connection unfollows everything it followed.

Events, to the following connection only:

```json
{"type":"transcript-appended","paneID":"1B4E…","thread":"main","items":[…],"removed":[],"newer":"16777220:9182:1733400000000@2106001","pending":"toolu_01…"}
{"type":"transcript-reset","paneID":"1B4E…","thread":"main","reason":"new-session"}
```

- `transcript-appended`: new and updated items in list order, removed ids, the next cursor, and
  `pending` as in a window. A read that found nothing sends nothing.
- `transcript-reset`: the follow is over; take a fresh window. `reason` is `new-session` (the
  hooks named another file for the pane: a `/clear`, a resume; for a subagent thread, the pane's
  session changed), `replaced` (the file at the path changed identity, shrank, or became a
  symlink) or `gone` (deleted, the pane closed, or the pane's agent ended and did not come back
  within 30 s).

**One reader per transcript.** The daemon keeps one follower per pane and thread, shared by
every connection following it, from the first follow to the last unfollow: a file watch
coalesced over 150 ms, a 2 s poll as well, and per read one open, one `fstat` and one read of the
bytes appended. A line still being written waits for the next read.

### 15.5 `transcript-item`

Inputs: `pane_id`, `thread?`, `item_id` (at most 256 characters), `part`: `output` (a tool's
whole output), `input` (its whole input: a shell command, a call's arguments), `diff` (an edit's
whole diff) or `text` (an agent reply, thinking or notice cut in the window). Anything else is
`bad-request` (`"transcript-item: part must be one of output, diff, input, text"`).

Reply: `{ok, pane_id, thread, item_id, part, text, truncated}` for `output`, `input` and `text`,
the text at most 256 KB (`truncated: true` when cut) with terminal colour codes removed from
command output; or `{ok, pane_id, thread, item_id, part: "diff", diff}`, a `Diff` of at most
5,000 lines (`more: true` when cut). An Edit's `originalFile` (the whole file before the change)
is never read into a reply. Refusals beyond §15.2: `unknown-item` (`"no item '<id>' in this
transcript"`) and `no-detail` (`"item '<id>' has no <part>"`).

The daemon remembers where every item it sent came from (the lines that built it, per file
identity), so an item is answered by reading those lines again; one it has forgotten (after a
restart) is looked for by paging back from the end within 16 MB.

### 15.6 The image route

`GET` or `HEAD` `/transcript-assets/c/<credential>/<pane_id>/<thread>/<ref>?size=thumb|full`
(`transcriptAssetPath` builds it). `credential` is the asset credential the image pane uses
(`sha256(token)`, base64url, `client/src/content/asset-credential.ts`), checked on every request
against the owner's and the live paired devices' (`createAssetCredentialGate`). `ref` is an
`ImageRef.ref`. `size` defaults to `full`; `thumb` is a JPEG at most 640 px on its long edge,
made once with `sips` and cached under the data dir (200 MB, least recently used out), or the
original where none can be made or it is no larger already.

The ref must name a line start inside the pane's current transcript (or the thread's), the line
at most 8 MB, and a block path of the ref grammar ending on an image block whose bytes are a PNG,
JPEG, GIF or WebP by their magic number, at most 20 MB decoded. A picture a record names only by
a path (a Codex `local_image` or `local_images` entry) is not served. A photo pasted into Codex
as a file is served all the same: Codex also writes its bytes into the model's copy of the
prompt, and the reader points the prompt's ref at that copy (chat-transcripts.md, "Images"), so
the route never reads the file. Everything wrong is the same `404 not found`. A picture is answered with its own `content-type`, `Cache-Control: private,
max-age=31536000, immutable`, an ETag of the bytes' sha256 (`"<hash>-thumb"` for a thumbnail;
`If-None-Match` answers 304), `nosniff`, and the pane assets' sandbox CSP.

### 15.7 `paste-image`'s two fields (phone attachments)

`paste-image` (`ws/desktop.ts`, TERM-043: a pasted image becomes a file in
`os.tmpdir()/kelpi-clipboard-images/` and its shell-escaped path is typed bare into the pane)
takes two additive fields:

- `mime`: `image/png` (the default) or `image/jpeg`. The bytes must be that type by their magic
  number (`"paste-image data is not a PNG"`, `"paste-image data is not a JPEG"`); anything else
  is `"paste-image supports image/png and image/jpeg, not '<mime>'"`. A JPEG is named `.jpg`.
- `type`: `false` writes the file and answers `{ok, pane_id, path, bytes}` without typing
  anything, so the composer decides when the path goes in; the file is named
  `phone-<uuid>.<ext>`. Omitted or `true` types the path as before (`clipboard-<uuid>.<ext>`). A
  value that is not a boolean is `"paste-image: type must be true or false"`.

Either way the name is minted by the daemon, the file is written new (`wx`, mode 0600) in the
daemon's temp folder, never in the workspace, and an image over 24 MB is refused before it is
decoded.

The phone's composer is the caller of `type: false` (phone-ui.md, "Photos and files"): it uploads
each photo as soon as it is picked, prepared on the phone as a JPEG of at most 1568 px with no
metadata, and pastes the answered paths ahead of the message's words when the person sends it.

### 15.7a `upload-file` (phone file attachments, T9)

A file the phone's composer attaches to a message for an agent pane, written unchanged to the
daemon's temp folder (CHAT-VIEW.md C9) under the name the person knows it by. WebSocket only, like
the `transcript-*` verbs: matched before the wire decode, so `kelpi` cannot send it, and the
control socket's vocabulary is unchanged. Implementation: `packages/daemon/src/ws/upload.ts`
(`createUploadChannel`, `safeUploadName`) behind `ws/sync.ts` `uploadCommand`; the name, the
request decoder, the limits and the error codes are `packages/protocol/src/upload.ts`.

```json
{"type":"command","id":"c12","payload":{"command":"upload-file","pane_id":"1B4E…","name":"Gate survey.pdf","mime":"application/pdf","data":"JVBERi0xLjQK…"}}
{"type":"command-reply","id":"c12","reply":{"ok":true,"pane_id":"1B4E…","path":"/var/folders/x1/abc/T/kelpi-phone-files/6f1e2d3c-…/Gate survey.pdf","name":"Gate survey.pdf","bytes":48213}}
```

Inputs:

- `pane_id`: a terminal pane in a layout (the same check as `paste-image`). Missing, over 128
  characters or containing `/`, `\` or NUL is `bad-request`; a pane that is not there, or not a
  terminal pane, is `no-pane` (`"pane not found: <id>"`, `"pane '<id>' is not a terminal pane"`).
- `name`: the file's name as it was picked or shared, a non-empty string of at most 1024
  characters (`"upload-file requires name"`). Only ever made safe, never used as a path.
- `mime` (optional): the phone's type for it. Lower-cased and its parameters dropped
  (`text/plain; charset=utf-8` is `text/plain`); empty is none; anything that is not a MIME type is
  `"upload-file: mime must be a MIME type"`. It only names a file that has no extension.
- `data`: the bytes, base64; an empty string is an empty file.

**Where.** `os.tmpdir()/kelpi-phone-files/<uuid>/<safe name>`: a folder of its own for each file,
so the agent sees a meaningful name and two files of the same name never meet. The shared
`kelpi-phone-files` folder is made with mode 0700 and must be a directory this process owns (on a
machine whose temp folder is shared, someone else could have made it first); a wider mode is
narrowed to 0700, and a link or another user's folder is refused (`failed`, `"could not write the
file: <folder> is not a folder"`). The `<uuid>` folder is made new with mode 0700 (one that
exists is never written into), and the file is created new (`wx`) with mode 0600. Nothing is ever
written in the workspace, so nothing appears in `git status`; nothing is typed into the pane.

**The safe name** (`safeUploadName`), in order:

1. NFC, so the name the agent reads is the one the phone showed.
2. Control characters (C0, DEL, C1) removed, and the invisible marks that reorder or disguise a
   name (bidi embeddings, overrides and isolates, zero-width spaces and joiners, the BOM).
3. The base name only: everything up to the last `/` or `\` dropped, so no separator is left.
4. White space at either end, and every leading dot, removed: no hidden file, no `.` or `..`.
5. Nothing left is `file`.
6. No extension, and a type on a short list, gains that type's extension (`notes` with
   `text/plain` is `notes.txt`; `application/pdf`, `text/markdown`, `text/csv`, `application/json`,
   `application/zip`, the common images and a few more).
7. Longer than 120 bytes in UTF-8 is shortened from the end of its stem, keeping the extension and
   never splitting a character.

**Caps.** At most 25 MB decoded (`UPLOAD_LIMITS.fileBytes`, 26,214,400 bytes). Judged first on the
base64 length, before anything is decoded (`too-large`, `"the file is over the 25 MB limit"`), then
on the decoded length for one just over (`"the file is 25.0 MB, over the 25 MB limit"`). The WS
server's 64 MB frame limit is above the largest such frame. Data whose length is not a multiple of
four, or that decodes shorter than its length promises (anything that is not base64: white space,
another alphabet, padding in the middle), is `bad-request`, `"upload-file data is not base64"`.

**Who may call it.** A session that authenticated with the owner's token or a live paired device's,
as for the transcript verbs (§15.1): the asset credential never opens a WebSocket. Never a plugin's
session: `{ok: false, error: "uploads are not available to plugins", code: "not-allowed"}`. It is
left out of the plugin operation hooks (`supported` in `ws/sync.ts`), because a hook sees the
payload, and the payload is the person's file. A daemon composed without it answers `{ok: false,
error: "uploads are not available", code: "failed"}`; one older than it answers `unknown
command`, which the phone shows as "This Mac runs a Kelpi from before file attachments".

Reply: `{ok, pane_id, path, name, bytes}`: `path` where it was written, `name` the safe name,
`bytes` the decoded length. Every refusal is `{ok: false, error, code}`, the codes being
`UPLOAD_ERROR_CODES`: `bad-request`, `not-allowed`, `no-pane`, `too-large`, `failed`.

The phone's composer is its caller (phone-ui.md, "Photos and files"): a file picked through the
`+`'s Files, an image the phone could not decode, or a file shared from another app, uploaded as
soon as it is attached and its path pasted ahead of the message's words when the person sends it.
Photos keep `paste-image` (§15.7), because an agent attaches a pasted `.jpg` path as a picture. A
file stays in the temp folder after the message, as the pasted images do.

### 15.8 The phone's side

One client file speaks these verbs: `packages/client/src/phone/chat/ws-transport.ts`, typed by
`packages/protocol/src/transcript.ts` (`TranscriptWindowReply<ChatItem>`,
`TranscriptFollowReply<ChatItem>`, `TranscriptAppendedMessage<ChatItem>`,
`TranscriptItemReply<Diff>`, `TRANSCRIPT_ERROR_CODES`, `transcriptAssetPath`), so a change to a
shape here fails the client's typecheck. It acts on the code and shows the sentence, with two
readings of `no-transcript` by its words: "has no transcript yet" is a file still to come (the
phone asks again every 4 s), and "changed while it was opened; try again" is a race (the phone
asks again at once). An `unknown command` reply with no code is a daemon from before these verbs,
and a code the phone does not know is shown as a refusal. Follows are counted per pane and thread
in the page, so `transcript-unfollow` goes out when the last view lets go, and a dropped socket
forgets them all (the daemon has closed them). The phone's Chat view and its tests are
phone-ui.md, Chat; the end to end test against a booted daemon is
`packages/client/src/phone/chat/ws-transport.daemon.test.ts`. The file viewer's verbs (§15.9,
§15.10) have one client file of their own, `packages/client/src/phone/viewer/viewer-host.ts`
(phone-ui.md, The file viewer), tested against a booted daemon in `viewer-host.daemon.test.ts`.

### 15.9 `transcript-file` (phone Chat T6)

A file the transcript names, opened for the phone's file viewer (CHAT-VIEW.md §3.4, §5.2, C5).
Inputs: `pane_id`, `thread?`, and exactly one of:

- `path`: a file, as the transcript names it (a `FileRef.path`): absolute, at most 4096
  characters, no NUL (`"transcript-file: path must be absolute, as the transcript names it"`,
  `"transcript-file: path is not a path"`);
- `image`: a picture of the transcript, by its `ImageRef.ref`
  (`^[0-9]{1,16}(\.[a-z][0-9]{1,6}){1,4}$`, `"transcript-file: image must be an image's ref"`),
  for the image viewer's "Image pane".

Neither or both is `"transcript-file requires path or image (one of them)"`, `bad-request`. The
pane must have a transcript (§15.2's `no-transcript` sentences), because what the session named
is read from it.

**What a path must be** (`transcripts/file-rules.ts`, CHAT-VIEW.md §4 rule 4), in this order.
Rules 1 to 4 are also what a paired device's `open` must pass (§8.1.1), so "Open on the Mac"
reaches no further than the viewer does:

1. **Plain.** Absolute with no `.`, `..` or empty segment: exactly the shape the reader writes, so
   a path that needed normalising is not one the transcript named (`bad-request`,
   `"transcript-file: path must be a plain absolute path, with no . or .. in it"`).
2. **Not a secret** as named (the list below; `not-allowed`, `"Kelpi does not show <name> on a
   phone: <why>."`).
3. **Named or inside.** The session named it (a Read, Write or Edit `file_path`, a Codex file
   change or image view: what the reader collected as it read the file, kept per file identity
   beside the item index, and looked for by paging back within 16 MB when forgotten), or its real
   path lies inside one of the pane's workspace roots: the workspace's repositories and worktrees
   and the pane's working directory, each with its own links resolved, never `/` or the home
   folder itself. Otherwise `not-allowed`, `"<name> is not a file this session named or one in its
   workspace."`, said before the disk is asked whether the file exists, so the verb is no oracle
   for anything else.
4. **Not a secret** as resolved: the real path is checked again, so a link cannot launder one.
5. **A regular file, as checked.** Opened with `O_NOFOLLOW | O_NONBLOCK` and compared by device
   and inode to the resolved path: a directory, a FIFO, a socket, a file gone, or one swapped
   between the two is `no-file` (`"<name> is not a regular file."`, `"<name> is not there any
   more."`, `"<name> changed while it was opened; try again."`).
6. **Under its viewer's cap** (`TRANSCRIPT_WIRE_LIMITS.viewerBytes`): markdown and text 2 MB, an
   image 20 MB, csv 64 MB. Over it, `too-large` (`"<name> is too large to show on a phone (over
   2 MB). Open it on the Mac."`).

**The secret list** (`SECRET_FOLDERS`, `SECRET_HOME_FOLDERS`, `SECRET_FILE_NAMES`,
`SECRET_EXTENSIONS`; matched by path segment, case-insensitively, on the path as named and as
resolved). A paired phone already holds the owner's shells (CHAT-VIEW.md §4), so this is
defence in depth: it keeps a phone screen, looked at in public and screenshotted, from showing a
credential an agent happened to read, and bounds what a lost phone shows before it is revoked.

| Refused | Why |
|---|---|
| A `.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker` or `.password-store` folder, anywhere | private keys, cloud and cluster credentials, registry auth, password stores |
| `~/.config/gcloud`, `~/.config/gh`, `~/.config/hub`, `~/.local/share/keyrings`, `~/Library/Keychains`, `~/Library/Cookies` | CLI tokens, keyrings, keychains, cookies |
| Every Claude Code config folder (`~/.claude`, `~/.claude_<n>`, each profile's `CLAUDE_CONFIG_DIR`) and Codex home (`~/.codex`, each profile's `CODEX_HOME`), except what is inside their `projects/` and `sessions/` | `.credentials.json`, `auth.json`, API keys; the transcripts themselves stay readable |
| Kelpi's own run and data folders, wherever the environment puts them | the owner token, `devices.json`, the database |
| `.env` and `.env.<x>` (not `.env.example`, `.sample`, `.template`, `.dist`, `.defaults`), `.envrc`, `.netrc`, `_netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `.pgpass`, `.htpasswd`, `.credentials.json` | environment secrets, tokens and passwords by their conventional names |
| `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` and their `_sk` forms (not the `.pub` halves) | SSH private keys by their default names |
| `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.keychain`, `*.keychain-db`, `*.kdbx` | private keys, certificate bundles, key stores, password databases |

**How it shows** (`viewer`): `markdown` (`.md`, `.markdown`, `.mdown`, `.mkd`), `image` (an image
name whose bytes sniff as PNG, JPEG, GIF or WebP), `csv` (`.csv`, `.tsv`), `text` (anything
else whose first 64 KB hold no NUL), or `none` (binary by name or by a NUL; a picture name whose
bytes are not a picture).

**An image ref** reads the picture exactly as the image route would (§15.6): one line, a ref that
ends on an inline image block, at most 20 MB decoded, its type from its magic number. Anything
else is `no-file` (`"That picture is not in this transcript."`). Its bytes are copied once into
`transcript-images/<sha256>.<png|jpg|gif|webp>` beside the database (mode 0600, at most 200 MB,
the oldest going first, never one an open viewer shows), and the viewer pane shows the copy.

Reply: `{ok, pane_id, thread, path, name, display, viewer, size, mtime, viewer_pane}`. `path` is
the real path that was checked (or the copy's), `name` the name as named, `display` relative to
the workspace root that holds it, else the path, `size` in bytes, `mtime` in epoch ms.
`viewer_pane` is `{pane_id, type, file_path}`, the viewer pane opened for this connection
(§15.10): `type` is `markdown` for the markdown AND the text viewers (the text one's content state
has `text` and never `html`), `image`, or `csv`. It is null exactly when `viewer` is `none`:
nothing is opened for a file the phone does not draw.

```json
{"type":"command","id":"c9","payload":{"command":"transcript-file","pane_id":"1B4E…","path":"/Users/drover/paddock-map/docs/rotation.md"}}
{"type":"command-reply","id":"c9","reply":{"ok":true,"pane_id":"1B4E…","thread":"main","path":"/Users/drover/paddock-map/docs/rotation.md","name":"rotation.md","display":"docs/rotation.md","viewer":"markdown","size":412,"mtime":1765012345000,"viewer_pane":{"pane_id":"8C1F…","type":"markdown","file_path":"/Users/drover/paddock-map/docs/rotation.md"}}}
```

### 15.10 Viewer panes, `viewer-seen` and `viewer-close`

A viewer pane (`transcripts/viewers.ts`, CHAT-VIEW.md C5) is a pane the daemon opens for a
phone's file viewer, and it is not like any other:

- **Outside every layout.** It is in no workspace's lanes, no tab, no split and no persisted
  snapshot: the store never holds it, so no state delta, snapshot, plugin listing or `pane list`
  ever names it, and the Mac's layout and focus never move. The content and csv services find it
  through `content/viewer-source.ts` when the store has no pane by its id, so `content-subscribe`,
  `csv-subscribe`, `csv-rows`, `csv-sort`, `csv-find`, `csv-find-step` and the `/pane-assets/`
  route serve it to the existing bodies unchanged.
- **Owned.** It belongs to the connection whose `transcript-file` opened it. To any other
  connection, a plugin's session above all, its id is a pane that does not exist: `"no pane
  matches '<id>'"` from the content and csv verbs, `closed` from `viewer-seen`, `closed: false`
  from `viewer-close`. A `content-*` or `csv-*` verb on it never reaches the plugin operation
  hooks.
- **Read only.** `markdown-set-mode`, `content-set-text`, `markdown-save`,
  `content-set-font-size`, `content-set-wrap`, `csv-edit` and `csv-discard`
  on it are refused, `"a viewer pane is read only"` (`CSV_READ_ONLY: …` for the csv verbs), and
  the plugin documents API does not see it. A csv viewer's state says `readOnly: {code: 'viewer',
  message: 'Opened from a phone, to read.'}`. Its file is read again on each load and each change
  through `readViewerFile`: opened without following a link and compared by device and inode to
  what §15.9 checked, so a file replaced since is not read ("… was replaced on disk; open it again
  from the chat.").
- **What the asset route serves for it**: an image viewer's own file, by its own name, while it is
  still the file that was checked and under the image cap (20 MB); a markdown viewer's sibling
  pictures (an image name, inside its folder after links, not a secret), so the preview's
  `![](map.png)` loads; nothing for a text or csv viewer, and never the document itself. A served
  asset counts as seen.
- **It follows its file.** A markdown or text viewer reads its file again on each change, as
  above. An image viewer's file is watched by the image watch (content-panes.md §12.4), which
  checks it again on each change (opened without following a link, a regular file with the same
  device and inode, under the cap) and sends `{type: 'image-changed', paneID, workspaceID}` to the
  owning connection alone, never as a broadcast; the phone's image pane loads it again. A file
  replaced, gone or grown past the cap is told once (the reload then meets the asset route's
  refusal, and the caption says it could not be reloaded) and is not watched again: the phone
  opens it from the chat. A transcript picture's copy never changes and is not watched.
- **Its life.** It closes when its viewer closes (`viewer-close`), when its connection closes (a
  phone that drops its link opens the file again when it is back), and when nobody has said it is
  on screen for `TRANSCRIPT_WIRE_LIMITS.viewerUnseenMs` (10 minutes; the reaper looks every
  minute). A connection holds at most `viewersPerConnection` (8); opening a ninth closes its
  oldest. A closed viewer pane's content and csv entries go with it.

`viewer-seen` inputs: `pane_id`. Reply `{ok, pane_id}`: the viewer counts as seen now. For a pane
that is closed or not this connection's: `{ok: false, error: "viewer pane '<id>' is closed; open
the file again", code: "closed"}`. The phone sends it every `viewerSeenEveryMs` (one minute) while
the page is visible, and when the page comes back into view. Any content or csv verb from its
owner on it counts as seen too.

`viewer-close` inputs: `pane_id`. Reply `{ok, pane_id, closed}`, always `ok`: `closed` says
whether this connection had it open. The connection's own content and csv subscriptions to it go
first.

Both verbs are refused to a plugin's session (`not-allowed`), and answer `{ok: false, error: "file
viewers are not available", code: "failed"}` on a daemon composed without them; a daemon older
than them answers `unknown command`, which the phone reads as "Viewing files needs a newer Kelpi
on this Mac".

"Open on the Mac" on the phone is the `open` verb (§8.1) with the agent pane as `pane_id`,
`focus: false`, the path as the transcript names it (a picture's copy for the image viewer) and,
for a subagent's file, that subagent's `thread`: it DOES put a pane on the Mac, beside the agent
and in the background, because the person asked for it. From a paired phone the daemon holds it
to the viewer's rules (§8.1.1), so it opens every file the viewer could, the ones too large or
not text enough for the phone included, and nothing else. The phone turns the button off when
the viewer was refused the file (`not-allowed`), and shows any other refusal as "Couldn't open it
on the Mac: <the daemon's sentence>". Nothing else in this section changes what the Mac shows.

| Command | Success payload keys (beyond `ok:true`) |
|---|---|
| transcript-window | `pane_id`, `thread`, `agent`, `title`, `items`, `older`, `newer`, `pending` |
| transcript-follow | `pane_id`, `thread`, `items`, `removed`, `newer`, `pending` |
| transcript-unfollow | `pane_id`, `thread` |
| transcript-item | `pane_id`, `thread`, `item_id`, `part`, and `text` + `truncated` or `diff` |
| transcript-file | `pane_id`, `thread`, `path`, `name`, `display`, `viewer`, `size`, `mtime`, `viewer_pane` |
| viewer-seen | `pane_id` |
| viewer-close | `pane_id`, `closed` |
| paste-image | `pane_id`, `path`, `bytes` |
| upload-file | `pane_id`, `path`, `name`, `bytes` |

---

## Compatibility rationale

These items record quirks that Kelpi preserves on purpose so the pre-port `kelpi` CLI, the
hook scripts and saved state keep working; each explains why the code does something odd.

1. **Two workspace resolvers with different semantics.** The strict resolver
   (UUID-wins → case-sensitive exact unique name → null) backs almost everything; the
   lenient resolver (UUID → case-insensitive **first-match** name → slug) backs only
   `pane-move-to-workspace` and graft's `--workspace`. Both are kept as-is for CLI
   compatibility (`packages/core/src/resolve/workspace.ts`); they could be unified later
   behind a flag, but note the lenient one has **no ambiguity guard**, two workspaces named
   "Dev"/"dev" resolve to whichever comes first in state order.
2. **Error strings are contract.** The CLI prints them verbatim and scripts grep them
   (e.g. the delete flow keys off `active_agents`, doctor keys off ping fields). The daemon
   emits them character-for-character, including the backticked repair hints and the em-dash
   free phrasing shown above.
3. **Reply-before-effect + pre-minted UUIDs.** `pane-split`/`pane-create` ack with a pane
   id that does not exist yet; the id is threaded into the creation path. The daemon
   guarantees the created pane gets exactly the acked id (single-threaded state mutation
   makes this trivial in Node; there is no await between mint and dispatch that could let
   another command interleave a conflicting layout change).
4. **`reply == null` legacy path.** Every handler runs its guards and performs the side
   effect on success even with no reply handle. The reply handle is never load-bearing for
   the mutation (`sendOK`/`ok` are no-ops on a null handle).
5. **Parked-pane asymmetry.** Agent lifecycle routing, `pane-sync`'s implicit scope, and
   graft's pane scope use the parked-inclusive lookup (`workspaceContainingPane`); every user
   pane command (`resolvePaneTarget`, list, capture, etc.) sees only visible panes
   (`workspaceContainingVisiblePane`). `pane list` never shows a non-layout pane.
6. **`pane-sync` reply is computed from post-mutation state.** The pre-port app replied with
   a prediction that cleared exclusions only when turning sync **off**, while the
   authoritative state change clears them on *every* activation transition and no-ops when
   unchanged; the two diverged when exclusions were staged while sync was off and the caller
   then ran `sync on` (the reply reported them excluded though the final state cleared
   them). Kelpi dispatches first and reads the workspace back (`handlers/pane/sync.ts:117`),
   so the reply always matches final state. The reducer's clear-on-every-transition and
   no-op-when-unchanged rules are unchanged.
7. **App-active / dock bounce.** The stop/notification suppression logic depends on "is the
   app frontmost" and "is this pane focused in the active workspace". In the daemon+client
   world `isAppActive` is "any attached client window is visible" (`boot/compose.ts:1779`),
   `isFocused` comes from the client-aware `deps.isPaneFocused` when one is wired (else the
   daemon's last-active workspace + focused pane); since #472 a client that reports its window
   unfocused attends nothing (agent-lifecycle.md §7.1), the attention request is broadcast to the
   attached clients and the Electron shell bounces the dock, and desktop notifications are
   broadcast to whichever client(s) can display them. The background-task suppression rule
   is kept exactly: count > 0 ⇒ pane stays `running`, no synthetic notification, no bounce.
8. **ISO 8601 formatting is uniform.** `pane-list`, `workspace-list` and graft all emit
   `YYYY-MM-DDThh:mm:ssZ` at seconds precision; `wireTimestamp` in
   `handlers/app/common.ts` strips the milliseconds `toISOString()` would add so the output
   matches what scripts already parse.
9. **Stable orderings in replies.** `synced_pane_ids` and the `excluded` array are sorted
   by UUID string; `pane-list` follows the tabs in bar order, each in layout-tree leaf order;
   `workspace-list`/`group-list`
   follow sidebar order with a dedupe + never-hide append; `group-reorder`'s reply filters
   dangling ids while the stored order keeps them at the tail. Scripts diff these outputs,
   so the sorts are preserved.
10. **The split-path encoding** (`"d"` + `L`/`R` per level, first-child ratio storage,
    clamp [0.1, 0.9]) leaks into the `pane-resize` reply (`split_path`, `ratio`,
    `target_share`). The layout tree exposes the same addressing
    (`handlers/pane/geometry.ts`, pane-layout.md §12.5).
11. **Worktree create is the only handler that mutates git.** It is async, replies late,
    and never creates groups (ambiguous/unknown group is rejected up front, before the
    worktree add, precisely so a failure can't orphan a group). Error text mining from git
    stderr (last `fatal:`/`error:` line, `git/names.ts:85`) is part of the UX.
12. **Preset back-fill on labels** dispatches one add-preset per introduced label with the
    gray default and relies on add-preset being a no-op for existing names. `add` marks
    *all* normalized values as introduced (even already-present ones) — harmless because
    of the no-op, and kept as-is.
13. **Persistence triggers.** With a single state store the model is the simplest faithful
    one: any dispatched action schedules the debounced persist, because boot subscribes the
    persistence layer to the store (`boot/compose.ts:883`). The explicit `deps.persist()`
    calls in the app handlers are redundant with that subscription; `session-end` alone
    forces an immediate flush.
14. **The `notification` command mutates status.** It is not just a toast: it routes
    through the agent-stopped state machine with the background count. Dropping that
    coupling would break the "awaiting input" status on Claude permission prompts.
15. **`pane-capture` is the only pane command with an async read**; the surface-died race
    answers with the exact `"pane closed during capture"` error. The terminal state lives
    in-process (ghostty-vt), so the race window is small, but the pane can still close
    between resolution and read, and a read that throws while the pane still exists gets
    the distinct `"pane capture failed: …"` line instead.
16. **Zoom interactions.** `pane-resize` refuses while zoomed (specific error), and
    `pane-move-to-workspace` un-zooms by restoring the saved layout minus the moved pane.
    Moving any other pane leaves the zoom on and takes the pane out of the saved layout too, so
    un-zooming (or a save, which writes the saved layout) never brings back a leaf whose pane
    lives in another workspace. Both touch points are preserved.
17. **`workspace-delete --prune-worktree` is daemon-side.** The CLI sends
    `prune_worktrees` and the daemon removes the workspace's linked worktrees from its repo
    associations (graft-git.md §8.7). The `path` field (first shell pane's cwd) is still
    emitted, for scripts and for a newer CLI's fallback against a daemon that predates the
    field.
