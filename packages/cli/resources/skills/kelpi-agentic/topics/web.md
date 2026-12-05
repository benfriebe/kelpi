# Kelpi web panes

A `web` pane is an in-pane browser with a URL bar, tabs, console capture, an element picker, private
mode and a cookies editor. An agent in one pane can drive or observe a web app in another, with
semantic verbs over the same DOM the picker sees. `kelpi web --help` lists every flag.

Reach for the lowest layer that solves the problem; `web exec` is the escape hatch.

| Layer | Verbs | Use when |
|---|---|---|
| Action | `web click`, `type`, `select`, `scroll`, `hover`, `key` | mutate the page |
| Query | `web text`, `attr`, `count`, `exists`, `dom` | read state |
| Wait | `web wait` | block until a DOM or URL change |
| Exec | `web exec` | compose calls plus custom JS in one round trip |

## Panes, tabs and capture

- `web open [--private] <url>` always creates a NEW pane, in the background, and prints
  `open ok: <pane-uuid>`: keep that UUID as your `--target`. It rejects `--target` / `--workspace`,
  and it splits the workspace's *focused* pane (often the user's, not yours), so move it with
  `kelpi pane move` if it lands somewhere awkward. Do not pass `--focus` unless the user asked.
- `web navigate <url>` redirects the active tab of an existing pane. `web url` reads its URL and
  title. `web back`, `web forward` and `web reload [--hard]` do what they say.
- `web tabs` lists a pane's tabs. `web tab-new [<url>]` opens one (`--no-focus` leaves it
  inactive); `web tab-select <ref>` and `web tab-close <ref>` take a tab UUID or a numeric index.
- **Local files.** `web open`, `web navigate` and `web tab-new` turn an explicit path (`./x`,
  `../x`, `/x`, `~/x`), or a bare name matching a file with an extension in the cwd, into a
  `file://` URL, so `kelpi web open report.html` works. Bare hostnames (`example.com`) and
  single-label hosts (`app`, `api`) stay URLs; use `./name` to force a path.
- **Targeting.** Every verb but `web open` takes `--target <name-or-uuid>` and `--workspace`, scoped
  like `pane send`: a label needs an origin pane or `--workspace`, a UUID resolves globally. All of
  them reply (JSON with `--json`) and exit non-zero on failure.
- `web capture --mode meta|text|screenshot` returns page state as JSON. A screenshot reply carries
  `png_base64` (small) or a `path` to a PNG in the system temp dir; the CLI prints the path.
- `web console [--since N] [--level error|warn|info|log|debug] [--clear] [--json]` drains the pane's
  console ring buffer; keep the cursor between polls. `--follow` streams new lines until Ctrl-C.
- `web open --private` keeps exploration out of the user's real session: cookies and caches are
  discarded on quit. `web private on|off` toggles it on an existing pane, which rebuilds the pane
  and loses live JS state.
- `web cookies list|clear|delete` edits the pane's own store (`clear --all` also removes caches and
  storage; `--domain` narrows it).

## Selectors

One string carries the selector:

| Form | Example | Resolves to |
|---|---|---|
| `css:<sel>` | `css:button.primary` | `document.querySelector(sel)` |
| `text:<exact>` | `text:Add to order` | smallest element whose trimmed `textContent` equals it |
| `text:/<re>/<flags>` | `text:/^Add to (cart\|order)$/i` | the same, by regex |
| `role:<role>[:name=<n>]` | `role:button:name=Confirm` | first element with that ARIA role (explicit or implicit) and accessible name |
| bare | `.foo`, `#bar`, `[data-x]`, `Add to order` | CSS if it starts with `. # [ > * :`, otherwise `text:` |

Text matching picks the smallest enclosing element: `text:Submit` on a page with
`<button>Submit</button>` resolves to the button, not `<body>`. It skips `<script>`, `<style>` and
`<template>`.

## Action verbs

```bash
kelpi web click  --target <X> <selector> [--double] [--right] [--at x,y]
kelpi web type   --target <X> <selector> <text> [--submit] [--no-replace]
kelpi web select --target <X> <selector> <value-or-label>
kelpi web scroll --target <X> <selector> [--top|--bottom|--smooth]
kelpi web hover  --target <X> <selector>
kelpi web key    --target <X> <key-name> [--selector <sel>]
```

- `web click` synthesises the full pointerdown, mousedown, pointerup, mouseup sequence at the
  element's centre, so libraries that listen for pointer or mouse events (react-dnd, framer-motion,
  custom dropdowns) fire. Without `--at`, the final click goes through `target.click()`: form,
  anchor and disabled semantics hold, but the click event's `clientX/Y` are 0. `--at x,y` offsets
  from the centre and dispatches a real `MouseEvent('click')` so listeners can read coordinates.
- `web type` writes through the prototype's native setter, so React / Vue / Svelte controlled
  inputs accept it, then dispatches `input` and `change`. `--submit` presses Enter and calls
  `form.requestSubmit()`. `--no-replace` appends instead of overwriting.
- `web select` matches an `<option>` by `value` first, then by visible label.
- `web key` accepts `enter`, `return`, `tab`, `escape`/`esc`, `space`, `backspace`, `delete`,
  `up`/`down`/`left`/`right` (also `arrowup` and so on), `home`, `end`, `pageup`, `pagedown`.
  Without `--selector` the key goes to `document.activeElement`.
- When the text or value itself looks like a flag, end the options with `--`:
  `kelpi web type css:#q -- --submit`.

## Query verbs

- `web text <selector>` clips at 1 MB (`--max-bytes N`), `web dom` at 16 KB, `web attr` at 64 KB;
  the JSON envelope reports `truncated`.
- `web attr <selector> <attribute>` exits 1 with no output when the attribute is absent, and 0 with
  empty output when it is present but empty (`present` in `--json`).
- `web count <selector>` prints the number of matches.
- `web exists <selector>` is the cheap one-shot check: the exit code is the answer (0 yes, 1 no),
  with no output. To poll, use `web wait`.

## Wait

```bash
kelpi web wait --target <X> (--selector <sel> | --url-match <substring-or-regex>) \
    [--for visible|hidden|exists|count=N|text=X] [--timeout 10]
```

One round trip blocks until the condition holds or the timeout fires, polling inside the page
every 100 ms. Use it instead of shell `until ...; do sleep 1; done` loops.

| `--for` | Meaning |
|---|---|
| `exists` (default with `--selector`) | the selector resolves to an element |
| `visible` | the element is connected, has client rects, and is not `visibility: hidden` (so `display: none` is not visible, and a `position: fixed` overlay is) |
| `hidden` | the element is absent, or not visible as above |
| `count=N` | exactly N elements match |
| `text=X` | the element matches and its trimmed text equals `X`, or matches `/regex/flags` |

With `--url-match`, it waits for `location.href` to match the substring or regex. Exit 0 prints
`matched <condition> in <N> ms`; a timeout exits 1 with `kelpi web wait: timeout` on stderr
(`waited_ms` is in the `--json` envelope).

## Exec

```bash
kelpi web exec --target <X> (--file <path> | <js>) [--timeout 30]
```

Your script runs inside an async wrapper with `$` (find one element by selector), `$$` (find all)
and `kelpi` (the actuator: `kelpi.click`, `kelpi.type`, `kelpi.wait`, `kelpi.text`, ...). A single
trailing expression returns its value. Source containing `return`, `throw`, `if`, `for`, `while`,
`switch`, `try`, `do`, `let`, `const` or `var` is treated as statements, and then you write the
`return` yourself.

```bash
kelpi web exec --target X 'document.title'
kelpi web exec --target X 'window.__REDUX__.getState().cart.items.length'      # framework state
kelpi web exec --target X '$$("li.product").map(e => e.dataset.sku)'
kelpi web exec --target X '
  await kelpi.wait({selector: "text:Add to order", for: "visible"});
  await kelpi.click("text:Add to order");
  await kelpi.wait({selector: "[role=alert]", for: "exists"});
  return kelpi.text("[role=alert]").text;
'
```

The reply is `{ok: true, result: <json>}`, or `{ok: false, error, js_error: {name, message, line,
column}}` when the page throws. `--timeout` is how long the CLI waits for the reply (default 30 s)
and must cover any `kelpi.wait` inside the script, whose own timeout is separate.

## The element picker

```bash
kelpi web inspect --target <web-uuid> --send-to dev-agent      # arm it
kelpi web inspect-result --target <web-uuid> [--clear]         # read the last pick
kelpi web inspect --target <web-uuid> --disarm
```

The human's next click on the page pastes a fenced JSON block into the `--send-to` pane: `selector`,
`xpath`, `tag`, `id`, `outer_html` (clipped at 16 KB), `attributes`, `rect`, surrounding `text`,
`context_html` (clipped at 4 KB) and `url`. It is paste-only unless `--submit` is passed, which is
rarely what you want for an agent prompt. Control bytes are stripped before the paste, and page JS
cannot forge a payload. The picker disarms on a tab switch, a tab close or Escape. Use it when a
human is at the keyboard and you do not know the selector.

## Known limitation

Script injection is unreliable on `data:` URLs (they have an opaque origin). Console capture, the
picker and every action, query, wait and exec verb rely on injected scripts, so test those against a
real `http(s)://` or `file://` page. Navigation, `web capture --mode text` and tab management still
work on `data:` URLs.

## Recipes

**Drive a flow.** Find, act, wait, read, with no JS:

```bash
kelpi web open --private https://example-restaurant.test      # prints open ok: <uuid>
WEB=<the-printed-uuid>
kelpi web wait  --target $WEB --selector "text:Choose your table" --for visible
kelpi web type  --target $WEB "css:input[type=text]" "5"
kelpi web click --target $WEB "text:Confirm"
kelpi web wait  --target $WEB --selector "text:Margherita" --for visible
kelpi web click --target $WEB "text:Margherita"
kelpi web wait  --target $WEB --selector "[role=alert]" --for exists
kelpi web text  --target $WEB "[role=alert]"                  # "Margherita added to your order"
```

**Capture-then-fix loop.** Open the app with `kelpi web open http://localhost:3000`, then give a
worker pane the web pane's UUID and this job: poll
`kelpi web console --target <uuid> --json --since $cursor` every 10 s, keeping the cursor; on a JS
error, open the source and fix it; after each edit run `kelpi web reload --target <uuid>` and
`kelpi web wait --target <uuid> --selector '#app' --for visible` before checking the console again.

**Branch on intermediate values in one call.**

```bash
kelpi web exec --target $WEB '
  for (const size of ["Small", "Medium", "Large"]) {
    await kelpi.click("text:" + size);
    await kelpi.wait({selector: "[role=alert]", for: "exists", timeout: 3000});
    await kelpi.wait({selector: "[role=alert]", for: "hidden"});
    if ($$("li.cart-item").length >= 3) break;
  }
  return $$("li.cart-item").map(e => e.dataset.sku);
'
```

**Before and after screenshots.** `kelpi web capture --target <uuid> --mode screenshot` before and
after a change, and compare the two PNGs.
