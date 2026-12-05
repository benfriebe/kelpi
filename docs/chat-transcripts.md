# Chat Transcripts

Behavioural specification of the transcript reader behind the phone's Chat view (phone UI
phase 2, task T1): how Kelpi reads a Claude Code or Codex session file and turns it into one
small normalised model of chat items, which the daemon sends to a phone and the phone only
renders. It lives in `@kelpi/core` so the daemon uses it and a desktop Chat could later. The
design it implements is `CHAT-VIEW.md` (phone UI rebuild, phase 2) §1 to §3; this document
says what the code does, and where it filled in what the design left open.

Two rules shape everything below:

- **Never read a whole file.** Transcripts run to 143 MB (Claude Code) and 581 MB (Codex), with
  single lines of 5 MB. A window is found from the end of the file, lines are sorted by their
  first 512 bytes before any JSON is parsed, and every cost has a cap (§7).
- **One reducer over records.** A window read from the end and a follower reading what was just
  appended feed the same reducer, line by line in file order, so they can never disagree about
  what an item is.

Source files (TypeScript, `packages/core/src/transcript/`):

- `types.ts`: the model (§2), exported as `@kelpi/core/transcript`.
- `normaliser.ts`: the shared reducer: the item list, turns, deltas, the line entry points.
- `claude.ts`, `codex.ts`: what each agent's records mean (§3, §4).
- `classify.ts`: the prefix classifier (§5).
- `summary.ts`, `preview.ts`, `diff.ts`, `facts.ts`: folded summaries, output previews, diffs,
  questions and result counts.
- `images.ts`: image references and their resolution (§6).
- `detail.ts`: one item's whole output, input, diff or text, for `transcript-item` (§11).
- `cursor.ts`, `limits.ts`: cursors and the caps.
- `file.ts`: reading from disk, Node only, `@kelpi/core/transcript/file` (§7).
- `fixtures.ts`: synthetic transcripts for tests and scenarios, Node only,
  `@kelpi/core/transcript/fixtures` (§9).

Everything exported from `@kelpi/core/transcript` is browser-safe. The two Node-only modules
have their own subpaths so the web bundle never pulls `node:fs` or `node:zlib`.

## 1. The surface

```ts
import { createNormaliser } from '@kelpi/core/transcript';
import { readTranscriptWindow, TranscriptTail } from '@kelpi/core/transcript/file';

// A window: the last two turns, newest last, with cursors both ways.
const read = await readTranscriptWindow(path, 'claude', { renderMarkdown, root });
if (read.ok) send(read.window); // { agent, title, items, older, newer, pending }

// Paging back.
await readTranscriptWindow(path, 'claude', { before: window.older });

// Following: continue with the reducer that built the window.
const tail = TranscriptTail.fromWindow(path, read);
const next = await tail.read(); // { kind: 'appended', delta: { items, removed }, newer } | { kind: 'reset', reason }

// The reducer on its own, for lines from anywhere.
const reducer = createNormaliser('codex');
reducer.feedLine(line, offset);
const { items, removed } = reducer.take();
```

`renderMarkdown` turns agent prose into inert HTML; the daemon passes its preview pipeline with
raw HTML escaped (`CHAT-VIEW.md` §5.2). Without one, text is escaped into paragraphs. `root` is
the workspace root, for `FileRef.display`; without it, paths show relative to the session's
working directory.

The daemon's other needs are here too: `readRecordAt(handle, offset)` reads one checked line
(the read behind an image ref and a `transcript-item` request), `reducer.sourcesOf(id)` names the
lines that built an item, `reducer.paths` is the set of absolute paths the session itself named
(one of the two sets of files a phone may open, `CHAT-VIEW.md` §4 rule 4), and
`locateImage(agent, record, steps)` follows an image ref into its record.

## 2. The model

The items are `CHAT-VIEW.md` §2.1 name for name and field for field: `PromptItem`,
`AgentTextItem`, `ThinkingItem`, `ToolItem`, `TurnEndItem`, `NoticeItem`, `PeerItem`, with
`OutputPreview`, `FileRef`, `Diff`, `Hunk` and `ImageRef`. Every item is plain JSON: optional
fields are left off rather than set to undefined, so two items compare by their serialisation.

What §2.1 named without spelling out, or the phone's chat parts asked for, is marked `NOT IN
§2.1` in `types.ts`:

| Addition | Shape | Why |
| --- | --- | --- |
| `PeerItem` | `{ from, text }` | §2.1 lists it in the union with no body; §5.2 draws a bubble with the sender's name |
| `AgentTextItem.more` | `true` when cut at 64 KB | so the phone offers Show all; named like `OutputPreview.more` and `Diff.more` |
| `ToolItem.url` | the URL a fetch reads | the pending card shows "the URL for a fetch" (§5.4) |
| `ToolItem.questions` | `ChatQuestion[]`: question, header, options, multiSelect, answer | the pending card shows the questions and options (§5.4) |
| `ToolItem.facts` | `{ tests?, matches?, files? }` | the meta on the right of a row ("4 passed", "7 matches") |
| `TurnEndItem.commandFiles` | `CommandFileRef[]`: a `FileRef` with `change?` (`create`, `delete`) and `added?`, `removed?` | files only a shell command changed, kept apart from `filesChanged` (edit tools only); [below](#files-a-command-changed) |
| `TurnEndItem.commandFilesMore` | a count | files the commands changed past what `commandFiles` names |
| `ChatWindow` | `{ items, older, newer, pending }` | §2.1's window paragraph |
| `TranscriptWindow` | `ChatWindow` plus `agent`, `title` | §3.2's `transcript-window` reply |
| `ChatCursor` / `Cursor` | an opaque string | §2.6 |
| `ChatDelta` | `{ items, removed }` | what one read changed; `removed` is new (§2.2 here) |

### 2.1 Ids

Stable across windows and updates; an update reuses its item's id, so the phone replaces in
place.

| Item | Claude Code | Codex |
| --- | --- | --- |
| A record-level item (prompt, notice, peer) | the record's `uuid` | the item's `id`, else `@<byte offset>` |
| A block of a reply (text, thinking) | `<message.id>:<block index>`, the index counted across the message's records | the item's `id`, shared with its `response_item` twin |
| A tool | the `tool_use.id` | the item's `id`, or the `call_id` for calls |
| A turn end | `<turn>:end`, one per turn whatever closed it | the same |
| A queued message waiting | `@<byte offset>` of its `enqueue` | (none) |
| A `!` shell line's output row | `<uuid>:run` | (none) |
| One file of a multi-file change | (none) | `<item id>:<n>` for the second file on |

### 2.2 Turns, deltas and removal

Every item carries its turn: Claude's turn-starting record's `uuid`, Codex's `turn_id`; items
before the first turn start belong to the turn `''`. A Claude turn starts at a prompt, a slash
command, a `!` line, a background task's notification or a peer's message; it ends at
`turn_duration`, at an interrupt, or, when nothing ended it, at the next turn's start, so
every turn but the live one folds.

`take()` returns what changed since it was last called: new items and changed ones in list
order, and `removed` ids. Only a queued message is ever removed: it waits at the end of the
list (`queued: 'waiting'`) until the agent takes it, and then goes; when Claude absorbed it
mid-turn, a separate `delivered` prompt appears where it landed. So the phone never moves an
item, it only adds, replaces and drops.

`pending` is the first of the trailing run of running tool items at the end of the file. The
file cannot say a call awaits permission (a call is written before its prompt), so the daemon
shows it as pending only while the pane is waiting, and the reducer never sets
`pending-permission` itself.

## 3. Claude Code

Every row of `CHAT-VIEW.md` §2.4 is implemented and tested (`claude.test.ts`). The order of
the user-record tests matters and is one function, `claudeUserKind`, shared with the window
finder: a tool result; a compaction summary (`isCompactSummary`, a plain string that would
otherwise read as a prompt); a peer (`origin.kind: 'peer'`, which is also `isMeta`, so this
runs before the meta skip); an interrupt marker; meta; then the leading tag (`<command-name>`,
`<bash-input>`, `<task-notification>`, and the injected ones); then a prompt. A string that
starts with a tag Kelpi does not know is a prompt, so a person typing `<div>` is not lost.

Tool results update their call by `tool_use_id`. The structured `toolUseResult` is read field
by field and never copied: an Edit or Write result carries `originalFile`, the whole file
before the change, and nothing of it reaches an item (`claude.test.ts` checks a marker never
appears). A refused call (`The user doesn't want to proceed…`, `Permission to use … denied`) is
`denied`; one with `interrupted` or the interrupt marker is `interrupted`.

A pending Edit or Write already carries the change it asks permission for, from
`old_string` and `new_string` or the content, so the pending card can show it (§5.4); the
result's `structuredPatch` replaces it.

### Files a command changed

A turn's end says which files it changed in two lists, by where the change came from:

- `filesChanged`: files an edit tool changed (Edit, Write, MultiEdit, NotebookEdit; Codex's
  patches and file changes). Each has a tool item with its diff, so the phone can count its lines.
- `commandFiles`: files only a shell command was seen to change. Claude Code 2.1.x records them
  on a Bash result as `bashEditDiff` (a `git checkout`, a `git merge`, a formatter).

A file in both counts as edited: an edit after the command takes the file over, and a command
after an edit leaves it where it is. Before this split, a `git merge` put about 60 files into
`filesChanged` with no tool item to count them, and the phone drew 60 chips saying "+0".

As surveyed (structure only, 28,702 results with a `bashEditDiff`):

- `changedFiles` names up to 200 absolute paths, every created and deleted one among them.
- `createdFiles` and `deletedFiles` (newer releases) say which those are.
- `files` carries the hunks of the first five, `{filePath, hunks, created?, deleted?}`. Every hunk
  surveyed held all the lines its header counts.
- `files.length + moreFiles` is how many changed in all. It is more than `changedFiles` names only
  past the 200.
- `shared`, `screened`, `unavailable` and `skipped` say nothing about which files changed.
- No error result carried one.

So a command file has `added` and `removed` only when every command of the turn that changed it
carried its hunks. A file past the first five has none, and the phone draws no count for it, never
"+0". A turn names at most `TRANSCRIPT_LIMITS.commandFiles` (200). `commandFilesMore` counts the
rest, and the files a command did not name. Both fields are left off when empty, so a turn with no
command changes is the JSON an older daemon sent. An older phone ignores both, and shows the
edited files alone. A newer phone reading an older daemon sees every file in `filesChanged`, and
treats them all as edited.

## 4. Codex

C4 settled the order: the items format (0.153 and later) first. `event_msg` / `item_completed`
items are the clean source; `response_item` records are the model's view and are read only
where the items leave a gap. How the two line up, as surveyed (structure only):

- An `AgentMessage` item and its `response_item` assistant message share an id, as do a
  `Reasoning` item and its `response_item` reasoning, so either creates the item and the other
  updates it.
- A `UserMessage` item does not share an id with the `response_item` user message (which also
  carries injected context), so prompts come only from `UserMessage` items, or from the older
  `event_msg` / `user_message` in a file with no items.
- **A photo pasted as a file** (T7's §8 check, Codex 0.172) is in both: the user `response_item`
  just before the item carries its bytes as an `input_image` data URL, and the `UserMessage` item
  names only the file, as a `local_image`. The reader holds the copy's pictures as refs into the
  copy's line and gives the prompt those, one for each of its pictures in order (`image` and
  `local_image` alike), so the picture is served from inside the transcript (§6). It does so only
  when the copy has exactly as many pictures as the prompt (a file Codex could not read is a line
  of text in the copy, and a wrong picture is worse than a missing one). Injected context between
  the two leaves them held; any other user message replaces them, and a new turn lets them go. An
  older `user_message` event gets the same when all of its pictures are `local_images`.
- Commands run inside the `exec` custom tool, a script that can run several, each its own
  `CommandExecution` item with its own id. The `exec` call is therefore not an item; it frames
  the `ImageView` items that arrive between the call and its output, whose output holds the
  pictures in order. A reader that starts inside a frame (a window entered at a safe cut) keeps
  its `ImageView` items waiting for the next output with pictures, and a window never records a
  cut inside a frame.
- `SubAgentActivity`, `CollabAgentToolCall` and a sleep's `Extension` reuse the call's
  `call_id` and arrive between the call and its output.
- **Files a command changed** are not recorded, so a Codex turn has no `commandFiles`. Surveyed
  (structure only, 1,011 rollouts, 45,325 `CommandExecution` items):
  - a `CommandExecution` carries `command`, `cwd`, `parsed_cmd` (`read`, `search`, `list_files`,
    `unknown`, with the `path` it reads), its output and exit code;
  - no item or event names a file a command wrote, and no rollout has a `turn_diff`;
  - only `FileChange` items and `patch_apply_end` events carry changes, with diffs, and those
    are edits (`filesChanged`).
- A compaction is announced up to three times (`compacted`, `context_compacted`,
  `ContextCompaction`) and is one notice. The `compacted` line is read from its first 64 KB
  only: its `replacement_history` is the whole new context.

The older format (T8): files with no items (interactive and `exec` sessions up to 0.147, review
threads up to 0.153, every subagent thread before 0.150) are read in full, and only while the
file has shown no items, so nothing is shown twice. Prompts are `user_message` events (a
`response_item` user message only in the oldest files, which have no events); replies are
`agent_message` events, whose `response_item` twin only adds a source; commands are
`exec_command` (or `shell`, `local_shell_call`) calls finished by `exec_command_end` or by their
output's header, with `write_stdin` polls folded into the command they poll; patches are
`apply_patch` with `patch_apply_end`; MCP calls end with `mcp_tool_call_end`; a subagent is
`spawn_agent` with `collab_agent_spawn_end`, and its thread is an ordinary older file. The
survey behind each is `codex.ts`'s header. Show all has two gaps there still: a patch applied
through the shell, and a command's polled output.

## 5. The prefix classifier

Before any parse, a line is sorted on its first 512 bytes (`classify.ts`). Where the markers
sit, as surveyed, refines `CHAT-VIEW.md` §1.2's "type within the first 300 bytes":

- A Claude record outside the conversation starts with its type: `{"type":"api-request-blob"`.
- A Claude `user` or `system` record has its type third or fourth, under 128 bytes in, and a
  tool result's `"type":"tool_result"` follows under 384 bytes in.
- A Claude `assistant` record puts the whole `message` object before its top-level type, so
  `"type":"assistant"` can sit megabytes in; the prefix shows `"message":{…,"role":"assistant"`.
- A Claude `attachment` record likewise puts its `attachment` object first, so the prefix names
  the attachment's own kind.
- A Codex line is `{"timestamp":…,"ordinal":N,"type":…,"payload":{"type":…`.

A marker counts only where the record's structure puts it (before `"message":{`), and quotes in
JSON strings are escaped, so text that mentions a marker never matches. The classifier says
noise only on a positive match; anything unknown is parsed and left to the adapter.

## 6. Images

An image is never in the model: an `ImageRef` names its line by byte offset and its block by a
short path, `<offset>.<step>(.<step>)*`, for example `18843201.c2.i0`. The steps are a letter
and an index: `c` a content block, `i` an item inside a tool result, `a` a queued prompt's
block (Claude); `o` a tool output's item, `u` a `UserMessage` item's content, `m` and `l` an
older `user_message`'s data URLs and local paths, `c` a response item's content (Codex). At most
four steps; nothing else parses. Width and height come from the picture's own header, decoded
from the first 64 KB of its base64 (PNG, GIF, WebP, JPEG), and the media type is the one its
magic number says, so a record cannot mislabel what the route will serve. `locateImage` follows
a ref and returns the inline base64 or, for a Codex local image, the path; the daemon serves
only the first. A Codex photo pasted as a file is named by a `c` ref into the model's copy of the
prompt, which holds its bytes (§4), never by its path.

## 7. Reading files

**A window** (`readTranscriptWindow`, `CHAT-VIEW.md` §3.3):

1. Backwards from the cursor (or the end) in 256 KB chunks, classifying each line on its prefix.
   A line that may start a turn is parsed and tested with the reducer's own function. Stop at
   the start of the `turns`th turn (default 2), after 16 MB, or at the start of the file.
2. Forwards from there to the cursor through a fresh reducer. Noise lines are never decoded; a
   line past 8 MB is never buffered and, unless it is noise, becomes "A record too large to
   show"; a line still being written is left for the next read.
3. Over 200 items, start later at a safe cut, so calls stay with their results.

A safe cut is a turn start, the start of a new Claude message, or a Codex item. When the newest
turn alone is longer than the budget, the window enters it at a safe cut and the finder walks
on, on prefixes alone, to learn which turn it is (up to 256 MB, else the turn id is `~<offset>`),
so the page that later holds the turn's start agrees. A page that ends where the next turn
begins closes its last turn as reading on would. A waiting queued message shows only at the
live edge. When a live window holds no `ai-title`, the finder looks up to 2 MB further back for
one.

**Cursors** are `<dev>:<inode>:<birth ms>@<offset>`, opaque to the phone. A cursor for another
file, past the end, or not at a line start is refused (`replaced`, `bad-cursor`).

**Following** (`TranscriptTail`): each `read()` is one open and one `fstat`; the same identity
and more bytes feed the new whole lines; another identity or fewer bytes is a reset
(`replaced`), a missing file `gone`. Watching and timers are the daemon's.

**Measured** on this Mac (Apple silicon, warm page cache, best of five; `perf.test.ts` prints
them on every run): the last window of a 150 MB synthetic Claude transcript in about 4 ms
(2.5 MB scanned), of a 150 MB Codex rollout in under 1 ms, and the worst case, one 150 MB Claude
turn that forces the walk back for its turn id, in about 80 ms.

## 8. Limits

`TRANSCRIPT_LIMITS` holds `CHAT-VIEW.md` §3.6's numbers: 16 MB scanned per window, 200 items,
8 MB per line, 64 KB of agent text, 2 KB of command, 12 head and 4 tail lines of output in at
most 2 KB, 400 diff lines per file, 256 KB and 5,000 lines for `transcript-item`. Reading
details are there too with their reasons: 256 KB chunks, a 512-byte prefix, a 256 MB turn
search, 5,000 items held by a long-lived reducer, 64 KB read of a `compacted` line. One
addition is not in §3.6: a turn-end names at most 200 files a command changed
(`commandFiles`), and counts the rest.
The daemon adds the wire's own caps (`TRANSCRIPT_WIRE_LIMITS`, `@kelpi/protocol`): `limit` turns
at most 20, 32 follows per connection, an image served at most 20 MB decoded and its thumbnail at
most 640 px on its long edge, and a 200 MB thumbnail cache (socket-handlers.md §15).

## 9. Fixtures

`ClaudeTranscriptBuilder` and `CodexRolloutBuilder` write synthetic records one call at a time
with a clock, ids and the `parentUuid` chain, in the real key order (which the classifier
depends on). `claudeScenario()` and `codexScenario()` hold every shape of `CHAT-VIEW.md` §1 at
least once: noise and oversized lines, split replies sharing a `message.id`, parallel calls
branching the chain, images in prompts and in tool results, Edit `structuredPatch` with an
`originalFile`, thinking, compaction, queued messages, interrupts, peers, Codex items and
`compacted`; `codexLegacyScenario()`, `codexLegacySubagentScenario()` and `codexOldestScenario()`
the older format's (§4). A Codex prompt can carry `pasted` photos, written as 0.172 writes them.
`writeTranscript` can leave the last line cut mid-write. `writeLargeClaudeTranscript`
and `writeLargeCodexTranscript` stream a file of any size. The pictures are real PNGs; every
word, path and id is invented. **No real transcript is ever copied into the repository.**

## 10. Testing

`npx vitest run packages/core/src/transcript/`. `claude.test.ts` and `codex.test.ts` take each
row of `CHAT-VIEW.md` §2.4 and §2.5; `file.test.ts` covers windows, paging back until the pages
add up to the whole file, cursors, truncated and oversized lines, budgets and caps, and a
follower fed the same file in random-sized pieces that must end equal to a window of it;
`pieces.test.ts` the classifier, summaries, previews, diffs, tallies, images and cursors;
`perf.test.ts` the 150 MB gate (skip it with `KELPI_SKIP_TRANSCRIPT_PERF=1`); `detail.test.ts`
each part of `transcript-item` for both agents. The daemon's side is tested in
`packages/daemon/src/transcripts/*.test.ts`, `ws/transcripts.test.ts`, `boot/compose-chat.test.ts`
and the `chat-transcript` scenario. The phone's side reads it through one adapter,
`packages/client/src/phone/chat/ws-transport.ts` (phone-ui.md, Chat), tested against a booted
daemon in `ws-transport.daemon.test.ts` and in a real window by the UI audit's `phone-chat*`
steps (`phone-chat`, `-tray`, `-attach`, `-long`, `-threads`, `-perf`, `-files`), all of them on
synthetic transcripts from §9.

## 11. The daemon side (phone Chat T4)

The daemon serves this model to phones through the WebSocket verbs of socket-handlers.md §15
(`packages/daemon/src/transcripts/service.ts`), and uses this module as follows.

- **Windows** are `readWindowFromHandle` on a handle the daemon opened itself, without following
  a link and compared by device and inode to the file the locator just re-checked, with
  `renderMarkdown` set to the daemon's `renderChatMarkdown` (the release notes' rules: raw HTML
  escaped, http(s) links only; a markdown image becomes a link to it, never an `<img>`) and
  `root` set to the pane's repository or worktree when it works inside one.
- **Following** does not use `TranscriptTail`. The daemon's follower (`follower.ts`) holds the
  reducer of a window of the file, as `TranscriptTail.fromWindow` would, and reads the appended
  bytes itself with `feedRange`, so each read opens the file with `O_NOFOLLOW | O_NONBLOCK` (a
  symlink swapped in is a reset, a FIFO named like the file cannot hang a read) and checks its
  identity before feeding a byte. One follower serves every connection following the file.
- **Catching up** a connection whose cursor lies behind the follower uses `sourcesOf`: the gap
  is exactly the items with a source line at or after the cursor, which includes a tool whose
  result landed after it and a turn closed by a later prompt. A cursor from before what the
  follower holds is caught up by a one-off reducer (the window ending at the cursor, fed up to the
  follower's position), within one window's 16 MB budget.
- **`transcript-item`** reads again the lines that built the item (`sourcesOf`, remembered per
  file identity for every item sent, else found by paging back within 16 MB) and hands their
  parsed records to `itemDetail(agent, detailSubject(item), records, part)` (`detail.ts`):
  `output` (Claude's `tool_result`, Bash's `stdout` and `stderr`, a `!` line's output; Codex's
  `CommandExecution.aggregated_output`, a call's output, `exec_command_end`), `input` (the call's
  input or arguments, a command line), `diff` (`structuredPatch`, a created file's content, the
  call's strings; a `FileChange`, `patch_apply_end` or `apply_patch` file by its `:<n>` index)
  and `text` (a reply's text blocks merged as the adapter merges them, a thinking block, a
  compaction summary). Text is capped at `detailBytes` (256 KB, `truncated`), diffs at
  `detailDiffLines` (5,000, `more`), and `originalFile` is never read. `detailSubject` is the few
  hundred bytes of an item that this needs, so the daemon keeps it instead of the item.
- **Images** are `parseImageRef`, `readRecordAt` (one line at a line start, at most 8 MB) and
  `locateImage`; only an inline picture is served, its type taken from `sniffImage` on the
  decoded bytes. A `file` location (a Codex `local_image` or `local_images` path) names a file
  outside the transcript and is not served; a photo pasted into Codex as a file has an inline ref
  instead (§4, §6), so it is served like any other.
- **`transcript-file`** (phone Chat T6, socket-handlers.md §15.9) asks whether the session named
  a path from `reducer.paths`: every reducer whose items go out (a window, the follower, a
  catch-up) adds its `paths` to a set kept per file identity beside the item index
  (`ItemIndex.notePaths`, `names`), the follower's own reducer is asked next, and a path neither
  knows (a restart, a long session) is looked for by paging back within one window's 16 MB, as a
  forgotten item is. A picture opened as an image pane is read as the image route reads it.
- **`pending`** goes to the phone as the file says it, in windows and in every
  `transcript-appended`; the phone draws it as awaiting permission only while the pane is
  `waitingForInput`, so the reducer never has to set `pending-permission`.
- **`title`** is the newest `ai-title` the window read, else, for the window at the file's end,
  the newest within 2 MB before it (`findTitleBefore`); Claude Code writes one every turn or two, so a long session keeps its
  name. The phone says it in the session header while Chat shows ("Claude · Round grazing days
  down"). A follow carries no title: the phone takes a new one from its next window (a reset, a
  reconnect, a pane opened again).
