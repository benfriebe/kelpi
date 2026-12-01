# ghostty-web 0.4.0-kelpi.27 (vendored)

**Version labels.** These versions were tagged `-nex.N` before the Nex to Kelpi rename and were
relabelled `-kelpi.N` on 2026-10-03 with the same numbering, so an older commit, log or audit
record that says `0.4.0-nex.N` means the same build as `0.4.0-kelpi.N`.

A build of `ghostty-web` v0.4.0 carrying two open upstream PRs — applied after a line-by-line
review in the orchestrating session and explicit user authorization to integrate both, plus twenty-six
Kelpi-authored adaptations on top of them (`-kelpi.2`: the caret-anchored IME; `-kelpi.3`: an
`allowTransparency` that does something; `-kelpi.4`: a cursor that knows whether its surface has
focus; `-kelpi.5`: a `write()` that survives zero bytes; `-kelpi.6`: a paint that can be suspended;
`-kelpi.7`: default cells that follow a live theme; `-kelpi.8`: the scrollbar's backdrop strip is
repainted when the scrollbar goes away; `-kelpi.9`: replays receive fresh WASM storage; `-kelpi.10`:
every terminal on its own WASM instance; `-kelpi.11`: output never moves a scrolled viewport;
`-kelpi.12`: a disposed terminal is garbage, the document listener that pinned it is removed;
`-kelpi.13`: an `ESC[2K`'d row forgets it was ever wrapped; `-kelpi.14`: selected conversation
rows remain anchored when older history is trimmed; `-kelpi.15`: DOM focus preserves the embedder's pan position;
`-kelpi.16`: a search-highlight layer, and a public `select()` that lands on the row it names;
`-kelpi.17`: copying a selection joins soft-wrapped rows, history included; `-kelpi.18`: the
built-in link detection can be turned off, and an embedder-drawn link underline; `-kelpi.19`: a
double-click held and dragged selects whole words from the pressed word, a triple-click selects a
line and drags by lines, and a drag scrolls only once the pointer leaves the terminal; `-kelpi.20`: a
view scrolled to a fractional offset paints every row, so no line shows twice; `-kelpi.21`:
copy-on-select can be turned off; `-kelpi.22`: a click selects nothing; `-kelpi.23`: a drag selects
from the pressed cell to the cell under the pointer, both included, once it leaves a dead zone
around the press; `-kelpi.24`: the cursor is repainted when it changes, not every frame;
`-kelpi.25`: the render loop runs only when something has changed; `-kelpi.26`: a cell's height
can be adjusted by whole pixels; `-kelpi.27`: the canvas follows the display's scale after it opens).

**`-kelpi.13` is the first adaptation that is NOT TypeScript-only.** Every version up to `-kelpi.12`
shipped `ghostty-vt.wasm` byte-identical to the npm `ghostty-web@0.4.0` package; `-kelpi.13`
carries a libghostty-vt patch and therefore a rebuilt wasm. The Zig diff is kept beside this file
as `ghostty-vt-wrap-linkage.patch` so it can be reapplied, and the exact build recipe, which
reproduces the `0.4.0` wasm BYTE-IDENTICALLY when run without the patch, is in
"`ghostty-vt.wasm`: the Zig half, and how to rebuild it" below.

| Version | What it added |
|---|---|
| `0.4.0-kelpi.1` | upstream v0.4.0 + PR #120 + PR #159 + the local adaptations they needed |
| `0.4.0-kelpi.2` | the IME (hidden textarea **and** preedit) anchored to the cursor cell |
| `0.4.0-kelpi.3` | `allowTransparency` HONOURED: the default background is cleared, not filled |
| `0.4.0-kelpi.4` | `setFocused` — an unfocused surface draws ghostty's steady hollow cursor |
| `0.4.0-kelpi.5` | `write()` returns on ZERO bytes instead of throwing `RangeError` (N1 / N23) |
| `0.4.0-kelpi.6` | `setPaintSuspended` — the render loop can be stopped and the canvas frozen (N24) |
| `0.4.0-kelpi.7` | `setTerminalDefaultColors` — a DEFAULT cell is painted from the LIVE theme (N18) |
| `0.4.0-kelpi.8` | the frame after the scrollbar's last one repaints the strip its backdrop erased |
| `0.4.0-kelpi.9` | authoritative replays use fresh WASM storage while preserving the VT wrapper |
| `0.4.0-kelpi.10` | `createTerminal` instantiates the compiled module per terminal: no two VTs share a heap |
| `0.4.0-kelpi.11` | output pins a scrolled viewport to its lines instead of snapping it to the bottom; a keystroke scrolls to the bottom |
| `0.4.0-kelpi.12` | `SelectionManager.dispose` removes its document `mousedown` listener, so a disposed terminal (and, since `-kelpi.10`, its WASM instance) can be collected |
| `0.4.0-kelpi.13` | **wasm patch**: `ESC[2K` breaks the row's soft-wrap linkage on BOTH sides, so a column reflow can never glue an erased row to its neighbours (#165) |
| `0.4.0-kelpi.14` | **wasm + TypeScript**: native selection pins keep retained rows selected across scrollback trims; discarded endpoints clear and announce the selection (#170) |
| `0.4.0-kelpi.15` | terminal and selection DOM focus uses `preventScroll`, preserving the embedder's mirrored-canvas pan (#178) |
| `0.4.0-kelpi.16` | `select`/`selectAll`/`selectLines` convert rows through `viewportRowToAbsolute`; a search-highlight layer paints every visible match of a needle and a current match in the theme's `search*` colours (#306) |
| `0.4.0-kelpi.17` | **wasm + TypeScript**: `ghostty_terminal_is_screen_row_wrapped` reports a row's soft-wrap continuation by absolute row, history included; `getSelection()` joins soft-wrapped rows instead of putting a newline at every wrap, and keeps a wrapped row's trailing spaces; `Buffer.getLine` reports `isWrapped` for history rows (#323) |
| `0.4.0-kelpi.18` | `linkDetection: false` turns off the built-in link hover, pointer cursor and Ctrl/Cmd-click; `setLinkUnderline(segments)` underlines the cells an embedder names, in each cell's own foreground colour (#303) |
| `0.4.0-kelpi.19` | a double-click selects its word on the second PRESS, and a drag from it extends by whole words from that word; a triple-click selects the whole line (soft-wrapped rows included) and a drag from it extends by whole lines; the word under a double-click is measured on the row on screen when the view is scrolled back; a drag no longer auto-scrolls while the pointer is over the terminal |
| `0.4.0-kelpi.20` | the renderer maps rows through `Math.floor(viewportY)` like the selection, link hit-testing and search already did: a pixel-mode wheel left the offset fractional and the row where the live screen starts unpainted, so a neighbouring line showed twice |
| `0.4.0-kelpi.21` | `copyOnSelect: false` keeps a selection off the clipboard: a drag's release and a `dblclick` still select and announce, but do not copy; read at every copy, so it can be changed at runtime |
| `0.4.0-kelpi.22` | a single press selects nothing; a drag from it selects with Ghostty's threshold rule (a cell counts once the drag crosses 60% of it; replaced in `-kelpi.23`), so a click, or a press that wobbles over a cell boundary, neither selects nor copies; `hasSelection()` counts a single dragged cell |
| `0.4.0-kelpi.23` | a single-click drag selects from the pressed cell to the cell under the pointer, both included, once the pointer is 60% of a cell width from the press point in either axis; a selection that starts on a wide glyph's second half starts on its first (#404) |
| `0.4.0-kelpi.24` | the cursor lines are repainted and the cursor drawn only when the cursor as drawn differs from the last painted one (position, shown or hidden, style, focus treatment), not on every frame while `cursorBlink` is set; a DECTCEM hide now erases the cursor |
| `0.4.0-kelpi.25` | the render loop runs on demand: output, renderer setters, the blink timer, scrolling, the scrollbar fade, selection and input events wake it for a ten-frame tail, then it stops; a 2 s heartbeat renders anything still dirty |
| `0.4.0-kelpi.26` | `cellHeightAdjust`: whole CSS pixels added to (or taken from) every cell's height, settable at construction and at runtime; the glyph stays centred in the cell |
| `0.4.0-kelpi.27` | `setDevicePixelRatio`: the canvas's backing store is reallocated at a new display scale and repainted, with the grid, CSS size and selection kept; a frame frozen across the change is laid down at the scale it was painted at |

## Kelpi adaptation: the canvas follows the display's scale (`0.4.0-kelpi.27`, 2026-12-01)

**The defect.** `CanvasRenderer` read `window.devicePixelRatio` once, in its constructor, and
sized every canvas and scaled every context from that value for the rest of its life. The
per-frame "does the canvas need resizing?" check in `render()` compared against the same stored
value, so it never noticed a change either. A window that moved to a display of another scale
kept its backing store at the old one. The common case is a laptop with a 1x external monitor:
panes opened on the monitor have 1x canvases, and when the monitor is unplugged the window lands
on the 2x panel, where the compositor stretches each canvas to twice its size and every glyph
comes out soft. Users found that a reload (which rebuilds every terminal) fixed it.

**The change.** `CanvasRenderer.setDevicePixelRatio(ratio)` stores the new ratio and returns
whether it changed. `Terminal.setDevicePixelRatio(ratio)` calls it and, on a change, runs
`renderer.resize(cols, rows)` and one full render with the terminal's own scrollbar opacity. Cell
metrics are CSS pixels and do not depend on the ratio, so the grid, the canvas's CSS size and the
selection all stay as they were. That is why this is not routed through `handleFontChange`, which
clears the selection. Before `open()` the call does nothing, because the renderer reads the live
ratio when it is built. Noticing the change is the embedder's job, since one `matchMedia` watcher
can serve every terminal on a page. Kelpi's is `packages/client/src/terminal/display-scale.ts`.

**A frozen frame is laid down at the scale it was painted at.** `resize()` carries the frozen
frame across a resize while paint is suspended (`-kelpi.6`) and drew it at `frozen.width /
devicePixelRatio`. After a ratio change those two disagree: a 1x frame divided by the new 2 was
drawn at half its size. A ratio change inside a resize hold is likely rather than rare, because
unplugging a monitor usually resizes the window too. `backingRatio` records the ratio the backing
store was allocated at, and the frozen copy is scaled by that.

**Verification (2026-12-01).** `device-pixel-ratio.wasm.test.ts` covers the engine in jsdom: the
backing store goes 320x72 to 640x144 for a 40x6 terminal of 8x12 cells with the CSS size, grid,
metrics and selection unchanged; an equal or invalid ratio allocates nothing; a frozen frame is
drawn at 320x72 CSS (half size, 160x36, before the `backingRatio` fix); and `render()` alone
corrects a renderer that was only told the ratio. End to end, a dev instance built from this
tree was driven over CDP, with `Emulation.setDeviceMetricsOverride` standing in for a display
change. Every terminal canvas followed the live ratio through 2, 1, 2, 3, 2, 1.5 and 2 (1572x1102
backing over 1048x735 CSS at 1.5). In the reported scenario (override 1, open a pane, clear the
override) both panes went from 520x735 at 1x to 1040x1470 over 520x735 CSS.

**An emulation caveat for anyone re-running that check.** Chromium re-evaluates media queries
when a device-metrics override starts or ends, but not when one override replaces another: going
from an override of 1 straight to 3 dispatched no `change` event at all, not even on a fixed
`(resolution: 1dppx)` query that was never re-armed. Clear the override between steps. A real
move between displays is not an override and is not affected.

## Kelpi adaptation: a cell's height can be adjusted (`0.4.0-kelpi.26`, 2026-11-10)

**The gap.** The renderer's cell height was fixed by the font: `ceil(ascent + descent) + 2`.
An embedder could make rows roomier only by changing the font, which also changes the width.
Ghostty itself has `adjust-cell-height` for this.

**The change.** `RendererOptions.cellHeightAdjust` / `ITerminalOptions.cellHeightAdjust` is a whole
number of CSS pixels, default 0. `measureFont` adds it to the natural height and moves the
baseline down by half of the change, so the glyph stays centred. A shrink stops at the 2 px of
padding the natural height already carries. On shrunken rows every underline (SGR 4, an OSC 8
link under the pointer, the embedder's link underline and the hovered link range) is drawn inside
the row boundary so the next row cannot paint over it: `underlineOffset()` is the one rule all
four share. The
terminal option is mutable: `setCellHeightAdjust` remeasures, wakes the on-demand render loop
(`-kelpi.25`) and `handleFontChange` resizes the canvas, as for a font size change. Percentages
and display scale are the embedder's business: Kelpi turns `adjust-cell-height = 50%`, or a
count of device pixels, into CSS pixels before it gets here.

**`handleFontChange` no longer resets the canvas.** Upstream followed `renderer.resize()` with its
own `canvas.width`/`height` assignments in CSS pixels, the same block `-kelpi.6` guards in
`Terminal.resize()`. It wipes the canvas and drops the device-pixel-ratio scaling; the forced
render straight after repairs both, unless paint is suspended, when that render returns at once.
Nothing in Kelpi changed a font option on a live terminal before this version, so the path was
never run. A live row height change does run it, and one landing inside a resize hold left the
pane blank and at 1x backing resolution until paint resumed. The assignments are gone:
`renderer.resize()` already sizes the canvas and keeps a suspended frame (`-kelpi.6`).

**Verification (2026-11-24).** The built bundle in headless Chrome at device scale 2 and 1, a
40x6 terminal on the bundled face:
- adjust 0 to 4, not suspended: one canvas allocation (640x228 at 2x) where the upstream block
  made three (640x228, 320x114, 640x228);
- adjust 0 to 4 while suspended: the backing store is 640x228 with the context still scaled by 2
  and the frozen frame still on it (before the fix: 320x114, scale 1, every pixel transparent);
- adjust -2 at font sizes 8 to 16 px: the SGR, embedder-link and hovered-range underlines are
  drawn at the same offset with the same ink at every size (before the fix the two link
  underlines sat on the row boundary at 8 to 11 px and kept half their ink).

**Known limit.** Box-drawing and Powerline glyphs are plain font glyphs here, so in a taller row a
border that crosses rows shows small gaps. Native Ghostty draws them to fill the cell.

## Kelpi adaptation: the render loop runs on demand (`0.4.0-kelpi.25`, 2026-10-23)

**The defect.** Upstream's `startRenderLoop` chained `requestAnimationFrame` unconditionally, one
chain per open terminal, stopped only by `dispose()` (`terminal/mount-policy.ts` already said so).
Each frame called `render()`, which with `-kelpi.24` paints nothing on an idle terminal. But the
callback still kept Chromium producing frames at the display rate (120 Hz on a ProMotion panel),
so the renderer, the GPU process and macOS WindowServer all woke every frame for terminals showing
nothing new. Measured in a dev instance with five idle shells, the window visible: the renderer at
8.3% of a core and the GPU process at 16.3%; hiding the window took WindowServer down by 4–5 points.

**The fix.** `requestRender()` schedules a frame only if none is pending. Each frame it runs counts
toward `RENDER_TAIL_FRAMES` (10, about 80 ms at 120 Hz). Any wake resets the count, and when the
count is reached the loop stops scheduling. The tail covers state that settles over a frame or two
(the scrollbar strip restore from `-kelpi.8`, the search layer from `-kelpi.16`). The wake sources:

- output: `writeInternal`, plus `clear()` (which writes to the VT directly) and `resetForReplay()`;
- every public `CanvasRenderer` setter (`remeasureFont`, `setPaintSuspended`, `resize`, `setTheme`,
  `setTerminalDefaultColors`, `setFontSize`, `setFontFamily`, `setCursorStyle`, `setCursorBlink`,
  `setFocused`, `setSelectionManager`, `setSearchHighlight`, `setSearchCurrent`,
  `setHoveredHyperlinkId`, `setLinkUnderline`, `setHoveredLinkRange`, `clear`) and the blink timer,
  through `setInvalidateListener`. The blink timer wakes the loop only while the cursor can show
  (DECTCEM visible, view not scrolled back), so a focused pane whose app hides the cursor stays idle. These are in the renderer, not the terminal, because Kelpi
  calls `setTheme`, `clear` and `remeasureFont` on the renderer directly;
- `viewportY` and `scrollbarOpacity`, now accessors whose setters wake the loop, so the fifteen
  scroll paths (wheel, smooth scroll, scrollbar drag, auto-scroll, the `-kelpi.11` pin) and the
  scrollbar fade need no call of their own;
- selection changes: `SelectionManager.requestRender()`, which upstream left empty ("the render loop
  picks it up at 60fps"), now calls the terminal's. Every selection path goes through it, including
  a drag that has left the pane, which only the manager's `document` listeners see, and the
  auto-scroll tick at the live bottom, where `viewportY` cannot move;
- `mousedown`, `mousemove`, `mouseup`, `mouseleave`, `wheel`, `keydown`, the three `composition*`
  events, `focusin` and `focusout` on the terminal element, passive and in the capture phase.

A missed wake source would leave a stale frame, so a 2 s heartbeat calls `renderFrame()` while no
frame is pending. It is a no-op on a clean terminal, since `render()` paints only dirty rows. If the
heartbeat is ever seen doing work, the missing source belongs in `requestRender`. `requestRender`
and the frame callback do nothing without a renderer and a VT. Some test fixtures fake
`isOpen: true` around a bare `SelectionManager`, and a wake there must not schedule a frame.

`render()`'s canvas-size check now compares against `Math.floor` of the device-pixel size, which
is what `resize` actually stores, since `canvas.width` truncates. Upstream compared against the
unrounded product, so whenever cell width × DPR was fractional (a 2.6 DPR Android phone, for
example) every frame resized the canvas and redrew every row. Upstream's endless loop hid that
cost. Here, `resize` wakes the loop, so the loop never went idle and a phone's page stopped
responding as soon as a terminal opened.

Measured after the fix, same dev instance, five idle shells, window visible: renderer 0.4%, GPU
process 0.9%. In the installed app with agent panes open and nobody typing, the renderer averaged
2.0% and the GPU process 1.9% over 20 s, against about 15% and 12% for `-kelpi.23`; that run had
macOS Reduce Motion on, which also stops the sidebar's breathing agent dot.

TypeScript only; the WASM is unchanged from `-kelpi.17`. Rebuilt with
`TMPDIR=<scratch> pnpm vendor:build` under Node 24.18.0 / pnpm 10.28.1, which resolved vite 4.5.14,
vite-plugin-dts 4.5.4 and typescript 5.9.3; the declaration step printed the four pre-existing
`Bun` / `fs/promises` errors in `lib/ghostty.ts` and the build went on. pnpm refused the scratch
install over ignored build scripts (`@biomejs/biome`, `esbuild`), so the build ran with
`pnpm_config_strict_dep_builds=false`. `dist/ghostty-web.js` is 743,854 bytes and
`dist/ghostty-web.umd.cjs` 669,535 bytes; the embedded-WASM check passes for both bundles and the
installed copy. Covered by `packages/client/src/terminal/render-on-demand.wasm.test.ts` (an idle
terminal leaves no frame pending; a write, `renderer.setFocused` and a `viewportY` set each schedule
one; a selection drag outside the pane schedules one per move; `dispose` leaves none; a terminal at
a 1.37 DPR goes idle). The upstream loop fails it: its
frame queue never empties.

## Kelpi adaptation: the cursor line is repainted when it changes (`0.4.0-kelpi.24`, 2026-10-23)

**The defect.** `render()` redrew the cursor's line on every frame when
`cursorMoved || this.cursorBlink || this.cursorStateDirty` held. `cursorBlink` is the SETTING, not
the timer. It stays true when `setFocused(false)` stops the blink (`-kelpi.4`), so every terminal
with blink enabled, focused or not, repainted that row 120 times a second while looking still.
Kelpi turns blink on by default (`packages/client/src/terminal/renderer.ts`), so every mounted
terminal did it. Each repaint is a canvas update Chromium has to composite and hand to macOS
WindowServer. On the reporting machine that was a constant share of WindowServer's ~45% CPU.

**The fix.** `render()` keeps `paintedCursor`, a snapshot of the cursor as the last frame left it
on the canvas: position, whether it was drawn (DECTCEM visibility, blink phase, scrolled back or
not), style and focus treatment. When this frame's cursor differs, the old and new cursor rows are
repainted and the cursor is drawn. When it doesn't, neither happens. The cursor is also drawn when
a row walk painted over its cell. One comparison replaces the separate triggers, and covers the
cases the per-frame repaint had been hiding:

- DECTCEM hide (`CSI ?25l`) marks no row dirty (checked on the shipped WASM: dirty state 0, cursor
  unmoved, `visible` 0), so the previous cursor stayed painted, in an unfocused pane until its row
  was written and in a focused one until the next blink toggle;
- `renderCursor()` ran on every frame, touching every canvas even when nothing else changed;
- `setCursorStyle()` painted the new shape over the old one;
- a blink toggle on a hidden or scrolled-back cursor repainted the row for nothing.

`cursorStateDirty` and `lastCursorPosition` are gone. Measured on the first version of this fix
(which still drew the cursor every frame): a dev instance with five idle shells ran its renderer at
8.3% of a core against 15% for the installed `-kelpi.23` app (pane counts differed, so this is
indicative). The GPU process stayed busy (16%) because the frame loop itself still runs every frame.

TypeScript only; the WASM is unchanged from `-kelpi.17`. Rebuilt with
`TMPDIR=<scratch> pnpm vendor:build` under Node 24.18.0 / pnpm 10.28.1, which resolved vite 4.5.14,
vite-plugin-dts 4.5.4 and typescript 5.9.3; the declaration step printed the four pre-existing
`Bun` / `fs/promises` errors in `lib/ghostty.ts` and the build went on. pnpm refused the scratch
install over ignored build scripts (`@biomejs/biome`, `esbuild`), so the build ran with
`pnpm_config_strict_dep_builds=false`. `dist/ghostty-web.js` is 741,539 bytes and
`dist/ghostty-web.umd.cjs` 667,516 bytes; the embedded-WASM check passes for both bundles and the
installed copy. Covered by `packages/client/src/terminal/cursor-repaint.wasm.test.ts` (on the real
engine: an idle frame paints nothing; a focus flip, a style change, a DECTCEM hide and show each
repaint once) and a `vendor-engine.test.ts` marker that fails if the per-frame check comes back.

## Kelpi adaptation: a drag includes the cell under the pointer (`0.4.0-kelpi.23`, 2026-10-15)

**The defect (#404).** Since `-kelpi.22` a single-click drag came out one cell short at its end:
dragging across `conversation-00667` copied `conversation-0066`, and a run of `WSTART`, eight `漢`
and `WEND` copied as `WSTART漢漢漢漢漢漢漢漢WEN`. `-kelpi.22` took Ghostty's threshold rule
faithfully (`mouseSelection` in `Surface.zig`, now `SelectionGesture.zig` upstream): the cell under
the pointer counts only once the pointer is past 60% of its width in the drag's direction, and the
pressed cell only if the press was before 60% (forward) or after it (backward). People stop a drag
in the middle of the last character they want, and so do Kelpi's scenarios and audit (they drag to
`cellWidth * (col + 0.5)`), so the end cell always dropped out.

**The fix.** A single-click drag selects from the pressed cell to the cell under the pointer, both
included, as upstream ghostty-web, xterm.js and Kelpi before `-kelpi.22` did; dragged backward, the
cell under the pointer is where the selection starts and the pressed cell where it ends. What
`-kelpi.22` was for is kept by a dead zone instead of a threshold: there is no selection while the
pointer is within 60% of a cell width of the press point, `max(|dx|, |dy|) < 0.6 * cellWidth` in
canvas pixels. `dragSelection` decides that from the press point and the current pointer on every
move, holding no state, so a pointer that comes back into the dead zone shows nothing again. So a
click selects and copies nothing; a press that wobbles a couple of pixels over a cell boundary, or
now over a ROW boundary, selects nothing (the engine before `-kelpi.22` would have selected to the
row below); and dragging 7 px across a 10 px cell selects that one character. `pressPoint` now
keeps the press's canvas point (`x`, `y`) instead of how far across its cell it was, and
`pixelToCellX` and `stepCell` are gone. The dead zone is measured on the canvas, not against the
text, so output that scrolls text under a held press does not turn a wobble into a drag.

A wide glyph's second cell holds no character, and `getSelection` skips it (that is what keeps
spaces out of a copied `漢漢`). So a selection that STARTED on one (a backward drag released on a
glyph's right half, or a forward drag pressed there) left that glyph out of the copy, and the
renderer, which paints a wide glyph's background from its first cell, did not highlight it either.
`wideGlyphStart` moves such a start onto the glyph's first cell; an end on either half already
includes the glyph. Measured: without it, a backward drag from `WEND` to the right half of the
third `漢` copied `漢漢漢漢漢WEND` instead of `漢漢漢漢漢漢WEND`.

An auto-scroll tick has no pointer (the pointer is off the canvas), so it hands `dragSelection` a
stand-in: a point a full row beyond the edge the pointer left by, `(0, -height)` going up and
`(cols * width, (rows + 1) * height)` going down. The first build of `-kelpi.23` used the canvas
corner itself, `(0, 0)` and `(cols * width, rows * height)`. A press within the dead zone of that
corner (2 px into the top-left cell, say) then made every tick a wobble: the view scrolled, nothing
was selected however far it went, and the release copied nothing, where `-kelpi.22` copied the
history scrolled into view. A row beyond the edge is always out of the dead zone, because the press
is on the canvas.

Everything else `-kelpi.22` added is unchanged: a press selects nothing; it is pinned through
`trackSelectionForWrite` / `restoreSelectionAfterWrite` across a scrollback trim (#170) and
abandoned (`abandonPress`) if its row is discarded; `hasSelection()` counts a single dragged cell;
auto-scroll extends from the press when nothing is selected yet, from wherever on the canvas it was
pressed. Double- and triple-click and their word and line drags (`-kelpi.19`, `unitAnchor`) do not
use `dragSelection` and are unchanged.

TypeScript only; the WASM is unchanged from `-kelpi.17`. Rebuilt with
`TMPDIR=<scratch> pnpm vendor:build` under Node 24.15.0 / pnpm 10.28.1, which resolved vite 4.5.14,
vite-plugin-dts 4.5.4 and typescript 5.9.3; the declaration step printed the four pre-existing
`Bun` / `fs/promises` errors in `lib/ghostty.ts` and the build went on. After the auto-scroll
stand-in fix, `dist/ghostty-web.js` is 741.46 kB as vite reports it (741,032 to 741,537 bytes),
`dist/ghostty-web.umd.cjs` 667.56 kB (667,568 bytes); the embedded-WASM check passes for both
bundles and the installed copy (sha256 `fb2e9d5d…`, 426,715 bytes, the tracked `ghostty-vt.wasm`).
Covered by `packages/client/src/terminal/copy-on-select.wasm.test.ts` (forward and backward drags
released in the middle of the end cell, `conversation-00667` whole, wide glyphs both ways, ending
on either half and pressed on either half, a press and release with no move, drift over a cell and
a row boundary, the dead zone entered and left, a one-character drag, the dead zone left in y alone
inside a cell and by a straight drag down a column, and auto-scroll up from 2 px into the top-left
cell and down from 2 px short of the bottom-right corner), a drag that has just started selecting held across a real trim in
`selection-scrollback.wasm.test.ts`, and the `-kelpi.23` markers in `vendor-engine.test.ts`. Two
`-kelpi.22` expectations changed with the rule: a late press in `q` released early in `k` now
copies `quick` (was `uic`), and a single-click drag from the middle of `i` to the middle of `o`
copies `ick brown fo` (was `ick brown f`).

## Kelpi adaptation: a click selects nothing (`0.4.0-kelpi.22`, 2026-10-13)

**The defect.** Users turned `copy-on-select` off because clicking from one pane to another
replaced the clipboard. Upstream's canvas `mousedown` set `selectionStart` and `selectionEnd` to
the pressed cell, and the document `mouseup` copied whenever `getSelection()` was non-empty, which
it is for any press on a printed character. `hasSelection()` called that one cell "no selection",
so the renderer drew nothing: the click looked like a click and silently put one character on the
clipboard. A press that moved a pixel or two over a cell boundary copied two. Kelpi's ⌘C reads
the same `getSelection()`, so after a click it copied that character instead of declining.

**The fix.** Ghostty's own rule (`Surface.zig`, `mouseSelection`, without its rectangle mode). A
single press records its cell and how far across it the pointer is (`pressPoint`) and selects
nothing. A drag then decides: a cell is in the selection only once the drag has crossed its
threshold, 60% of the cell width, in the direction of the drag. The pressed cell counts if the
press was before its threshold, the cell under the pointer if the pointer is past it, and every
cell between always does; when that leaves nothing, there is no selection. So a click, or a small
wobble, selects nothing and copies nothing, and one character is selected by dragging across it.
With no press-made single cell left, `hasSelection()` counts any non-null selection, so a dragged
single character is highlighted as well as copied. Double- and triple-click (`-kelpi.19`) are
unchanged.

A drag from centre to centre left out the cell it ended in, as Ghostty and Terminal.app do; it
used to be included, and is again since `-kelpi.23` (#404), which replaced the threshold rule
with a dead zone around the press. Auto-scroll extends from the press when nothing is selected yet. A press
that has not selected yet is pinned through `trackSelectionForWrite` like a selection is (#170),
so output that trims history under a held press moves the press with its text; if its row is
discarded the press is abandoned. Once a selection exists, the press moves with the selection's
start.

TypeScript only; the WASM is unchanged from `-kelpi.17`. Rebuilt with `pnpm vendor:build`.
Covered by `packages/client/src/terminal/copy-on-select.wasm.test.ts` (a click, a wobble over a
boundary, a one-character drag, a late press and an early release in both directions, a drag across
rows), a press held across a real trim in `selection-scrollback.wasm.test.ts`, and the
`-kelpi.22` markers in `vendor-engine.test.ts`.

## Kelpi adaptation: copy-on-select can be turned off (`0.4.0-kelpi.21`, 2026-10-08)

Upstream copies every selection the moment it is made: the document `mouseup` that ends a drag
(a double- or triple-click's included) and the `dblclick` listener both call `copyToClipboard`,
with no way for an embedder to say no. Kelpi's `copy-on-select` setting needs one.

**`copyOnSelect?: boolean`** (`ITerminalOptions`, default `true`, so upstream behaviour is
unchanged unless asked). `false` skips the `copyToClipboard` call at both sites and nothing
else: the selection is still made, highlighted and announced through `onSelectionChange`, so
the embedder's own copy (Kelpi's ⌘C reads `getSelection()`) and a long-press Copy pill still
have it. Those are the only two `copyToClipboard` calls the manager makes. The option is read
from `terminal.options` at the moment of the copy, so a runtime change (`terminal.options
.copyOnSelect = false`) governs the next release; `handleOptionChange` has a no-op case for it,
as for `disableStdin`.

No new listeners. TypeScript only; the WASM is unchanged from `-kelpi.17`. Rebuilt with
`pnpm vendor:build`. Covered by `packages/client/src/terminal/copy-on-select.wasm.test.ts` (the
installed bundle, the real WASM and the manager's own listeners: a drag, a double-click and a
bare `dblclick` with the option off, and a runtime toggle) and the `-kelpi.21` markers in
`vendor-engine.test.ts`.

## Kelpi adaptation: a fractionally scrolled view paints every row (`0.4.0-kelpi.20`, 2026-10-08)

**The defect.** Users reported an agent's output lines drawn several times in a pane, around
scrolling. Upstream's smooth scrolling (`c941889`, still on `main`) keeps `viewportY` fractional:
`handleWheel` converts a `DOM_DELTA_PIXEL` delta (every trackpad, and a mouse on macOS) to
`deltaY / lineHeight` lines with no rounding, and the offset rests wherever the deltas add up to.
Every other consumer maps a viewport row through `Math.floor(viewportY)` (the selection's
`getViewportY`, link hit-testing, the `-kelpi.16` search rows), and so did the renderer's index,
but its row walks chose between history and the live screen with `y < viewportY` on the RAW
offset. On the row `y = floor(viewportY)` the two disagree: the walk asks history for line
`scrollbackLength - floor(viewportY) + y = scrollbackLength`, one past its end, gets `null`, and
paints nothing. With `viewportY > 0` every other row is redrawn on every frame, so that one row
keeps whatever the previous frame left there. It is the row where the live screen's first line
belongs, so that line was never shown and, after a scroll of about a line, the row still held its
neighbour: the same line twice, following the boundary between history and the live screen as the
view moved (measured: at rest at 3.4 lines up, rows 3 and 4 both showed `line52` and `line51` was
missing). The hyperlink-hover row walk had the same comparison.

Claude Code's default (inline) renderer and codex both run on the main screen, where the wheel
scrolls this viewport, so this is what an agent pane showed. Claude Code's opt-in fullscreen
renderer (`"tui": "fullscreen"`) turns on mouse reporting in the alternate screen, so its wheel
goes to Claude and never moves `viewportY`.

**The fix.** `render()` floors the offset once, straight after the paint-suspend guard (which
must stay first, §N24), and every row walk, the cursor gate and the "scrolled" test use the whole
line: rows `y < floor(viewportY)` from history, the rest from the live screen starting at its row
0. The raw value is kept for `renderScrollbar`, so the thumb can still move smoothly. The forced
repaint on a viewport change now fires when the WHOLE-line offset changes, which is the only
change that alters a row. An offset under one line therefore draws exactly the bottom, cursor
included, as it reads.

**Not changed.** `viewportY` itself stays fractional, because that is how a slow trackpad
accumulates: rounding it would swallow every sub-line delta. The `-kelpi.11` pin still treats any
non-zero offset as scrolled, so a scroll that comes to rest under one line above the bottom shows
the bottom but stops following new output until a keystroke or a scroll to the bottom; that
predates this change and is left for its own fix.

TypeScript only; the WASM is unchanged from `-kelpi.17`. Rebuilt with `pnpm vendor:build`.
Covered by `packages/client/src/terminal/scroll-stale-row.wasm.test.ts` (the installed bundle, the
real WASM and the engine's own wheel listener with pixel deltas, over a context that records the
text each row last painted; all three cases fail on `-kelpi.19`) and the `-kelpi.20` markers in
`vendor-engine.test.ts`.

## Kelpi adaptation: double- and triple-click select words and lines, and drag by them (`0.4.0-kelpi.19`, 2026-10-04)

Upstream selected a word only in its `dblclick` listener, and the browser raises `dblclick` on
the RELEASE of the second click. The second press itself was an ordinary `mousedown`, which
started a cell selection at the pressed cell, so a double-click held and dragged ran by cells:
pressed in the middle of "quick" in "the quick brown fox" and dragged right, it selected "ick
brown fox". If the release then landed on a word, the `dblclick` replaced the whole drag with
that one word. A triple-click selected nothing at all: its third press was another cell press.

**The press.** The canvas `mousedown` reads `MouseEvent.detail`. On `2` it selects the word
under the pointer at once (blank space is its own one-cell word); on `3` or more it selects the
whole line, every column of the pressed row and of every row it soft-wraps across (`getUnitAt`
walks the `-kelpi.17` wrap flag both ways), so a wrapped command or URL is one line, as its copy
is. macOS keeps counting past three, and a fourth click is still a line. Either records the
selection as `unitAnchor` with its unit. A single press clears the anchor and starts a cell
selection as before.

**The drag.** Every place that moved `selectionEnd` to the pointer (the canvas and document
`mousemove` listeners and both auto-scroll directions) now calls `extendSelectionTo`. With no
anchor it sets `selectionEnd`, exactly as before. With one it moves by the anchor's unit, as
Ghostty, Terminal.app and iTerm2 do: behind the anchor, from the start of the word (line) under
the pointer to the anchor's end; anywhere else (inside the anchor included), from the anchor's
start to the end of the word (line) under the pointer. `selectionStart` is always one end of the
anchor, and the native pins (`-kelpi.14`) return the start they were given, so
`restoreSelectionAfterWrite` shifts the anchor's rows by as much as the restored start moved and a
trim mid-drag keeps the anchor on its text. `clearSelection` drops the anchor.

**The `dblclick`.** A double-click's press, which selected its word, sets `pressSelectedWord`; the `dblclick` that
follows consumes the flag and does nothing, so the drag survives the release. Kelpi's long press
(`renderer.ts`, `selectWordAt`) raises a `dblclick` with no press before it, which still selects
the word. A release off the canvas raises no `dblclick` on it, so the document `mouseup` clears
the flag there and a later long press is not swallowed. Chromium raises `dblclick` after the
second click only (measured: five rapid clicks raise one, after the second), so a triple-click's
press leaves the flag clear.

**The word lookup.** `getWordAtCell` now takes an absolute row and reads history through
`getScrollbackLine`. Upstream passed the VIEWPORT row to `getLine`, which reads the active
screen, so with the view scrolled back a double-click measured the word on a different line
from the one shown: on lines whose first words have different lengths it selected the wrong
number of cells. The drag needs the lookup on any row, history included, which is what exposed
it.

**No auto-scroll inside the terminal.** Upstream started drag auto-scroll whenever the pointer
was within 30 px of the canvas's top or bottom edge (`updateAutoScroll`, `AUTO_SCROLL_EDGE_SIZE`),
and every 50 ms the scroll step pulled the selection's end to the top-left (or bottom-right) cell.
At Kelpi's 15 px cell that band is two whole rows, and a two-line shell prompt sits on exactly such
rows: a drag along one had its end yanked onto the row above (below) on every tick and put back on
every move, so the selection jumped between rows and stayed yanked while the pointer held still.
Found in a dev instance on a fresh pane, where the word drag made it obvious; a cell drag had the
same fault. The canvas `mousemove` now stops auto-scroll instead, the band and its constant are
gone, and auto-scroll starts only when the pointer leaves the canvas above or below it (the
existing `mouseleave` and document `mousemove` listeners, unchanged). The cost: a pane whose canvas
meets the edge of the screen cannot be auto-scrolled past that edge; the wheel still scrolls.

No new document listeners (the `-kelpi.12` rule), and no new `absoluteRow:
this.viewportRowToAbsolute(` sites (the `-kelpi.16` count). TypeScript only; the WASM is
unchanged from `-kelpi.17`. Rebuilt with `pnpm vendor:build`. Covered by
`packages/client/src/terminal/selection-word-drag.wasm.test.ts` (the installed bundle, the real
WASM and the manager's own listeners, driven by the full double- and triple-click event sequences, on a canvas exactly the terminal's
height; twelve of its thirteen cases fail on `-kelpi.18`, and the one that passes is the
single-click drag that must not change) and the `-kelpi.19` markers in `vendor-engine.test.ts`.

## Kelpi adaptation: an embedder-drawn link underline (`0.4.0-kelpi.18`, 2026-10-03)

Issue #303. Upstream's link detection (`link-detector.ts` with `OSC8LinkProvider` and
`UrlRegexProvider`) underlines on plain hover, in a fixed `#4A90E2`, by its own rules: any of a
dozen schemes (`ssh:`, `mailto:`, `magnet:`, ...), one row only (the head of a soft-wrapped URL,
never its tail), an OSC 8 link underlined but given no pointer (`getHyperlinkUri` always answers
null, so the provider yields nothing), and never a file path. Kelpi's ⌘-click is not this
detector: it asks the daemon, which opens only http(s) URLs, OSC 8 links and existing `.md`
paths, refuses a URL cut off by a box border, and joins a soft-wrapped URL. So the underline
promised links the click refused and missed links the click opened.

**`linkDetection?: boolean`** (`ITerminalOptions`, default `true`, so upstream behaviour is
unchanged unless asked). `false` builds no `LinkDetector` and registers no providers in `open()`.
The mouse handlers stay installed because the scrollbar shares them, and each already returns
early with no detector: no hover underline (either kind), no `cursor` writes, no click
activation. `registerLinkProvider` throws as it always did before `open()`.

**`Terminal.setLinkUnderline(segments | null)`** with `ILinkUnderlineSegment = { row, col, width }`
(viewport rows as painted, `width` in cells). The renderer underlines exactly those cells, at the
SGR-underline position, in the cell's own foreground colour (`strokeStyle = fillStyle` after the
glyph, as SGR 4 is drawn; Ghostty draws a link's underline the same way), and skips a cell that
already carries SGR underline so it gets one line. The rows of the old and the new underline are
added to the frame's hyperlink rows, so the next frame repaints them, which is how the hovered
link range already repaints. Set before `open()`, it is carried onto the renderer `open()`
builds, as the search highlight is. The terminal never moves it: the embedder sets it again, or
clears it, when output or a scroll moves the text.

No optional chaining in `render()` (the paint-suspend guard rule above). TypeScript only; the
WASM is unchanged from `-kelpi.17`. Rebuilt with `pnpm vendor:build`. Covered by
`packages/client/src/terminal/link-underline.wasm.test.ts` (the installed bundle on the real
WASM over a 2D context that records strokes) and the `-kelpi.18` markers in
`vendor-engine.test.ts`.

## Kelpi adaptation: copy joins soft-wrapped rows (`0.4.0-kelpi.17`, 2026-10-03)

Issue #323. Drag-selecting a soft-wrapped line and copying it gave back one line per ROW:
upstream's `SelectionManager.getSelection()` appended `'\n'` after every row but the last, with no
wrap check, and trimmed trailing spaces from every row. So a long command or URL pasted back as
several lines (each newline a carriage return in a terminal), and a space that fell in the last
column of a row was lost even to a reader that joined the rows afterwards.

What changed:

- **wasm** (`ghostty-vt-screen-row-wrap.patch`, applied after the other two): a new export,
  `ghostty_terminal_is_screen_row_wrapped(term, y)`, returns `row.wrap_continuation` for the row at
  ABSOLUTE screen row `y` (`.screen` point, 0 = oldest history row). This is the numbering
  `SelectionManager` uses and `trackSelection` / `readSelection` already speak. The existing
  `ghostty_terminal_is_row_wrapped` is active-area only, so it cannot answer for a selection that
  reaches into scrollback.
- **`getSelection()`**: when the next selected row is a soft-wrap continuation of the current one,
  no newline is appended, and the current row is trimmed only of its never-written tail (cells
  with no codepoint, such as the spacer a wide character leaves when it wraps early) rather than
  of every trailing space. Rows ending in a real newline are trimmed and separated exactly as
  before. A wasm without the export (or a stub) answers "not wrapped", which is upstream's output.
- **`Buffer.getLine`**: a history row's `isWrapped` comes from the new export instead of the
  hard-coded `false` (the old TODO).
- **Known limit, shared with Ghostty**: the join reads the wrap flag only, as Ghostty's own
  `Screen.selectionString` does (`if (!row.wrap)` decides the newline). A program that moves the
  cursor back and overwrites a continuation row without erasing it leaves the flag set, so the
  rows still copy as one line.
- `GhosttyTerminal.isScreenRowWrapped` checks the export exists, so a separately fetched wasm
  older than `-kelpi.17` gives upstream's newline-per-row copy instead of throwing.

Rebuilt with the recipe in "`ghostty-vt.wasm`: the Zig half" with the third patch applied; the
two-patch build was first checked to reproduce the `-kelpi.16` wasm byte-identically (`9269d2ad…`).
Then `pnpm vendor:build` rebuilt the dist on top of it.

## Kelpi adaptation: search highlights, and `select()` on the right row (`0.4.0-kelpi.16`, 2026-10-01)

Issue #306: ⌘F over a terminal pane counted matches (the daemon searches its own copy of the
buffer) and showed none of them. Kelpi's only way to show one was `Terminal.select()` on the match
the daemon had stepped to, and that selection landed on the wrong row in any terminal with history.

**`select()`, `selectAll()` and `selectLines()`.** All three stored an absolute row as
`viewportY + row`. Everywhere else in `selection-manager.ts` an absolute row is
`scrollbackLength + row - viewportY` (`viewportRowToAbsolute`), and the renderer converts back with
`absoluteRowToViewport`, so the painted row was `row + 2 * viewportY - scrollbackLength`. That is
right with no history and usually off screen otherwise, where `normalizeSelection` returns null and
nothing paints. Measured on the shipped engine (40x8, 100 lines, 93 of them history): scrolled back
5 rows, row 0 shows `line89` and `select(0, 0, 6)` selected `line6`; at the bottom, row 2 shows
`line96` and `select(0, 2, 6)` selected `line3`. All six endpoints now go through
`viewportRowToAbsolute`, and both measurements answer `line89` and `line96`.

**The search-highlight layer** (`lib/search-highlight.ts`). Native Ghostty paints every visible
match (`search-background` / `search-foreground`) and the selected one (`search-selected-*`). The
embedder hands over a needle, never positions: `Terminal.setSearchHighlight({ needle,
caseSensitive })` (null clears it). The renderer finds the matches in the rows it is about to paint,
once per frame in which a row is dirty, the frame is forced (scroll, resize, screen switch) or the
query moved, and repaints the rows whose highlight changed, as it does for selection rows. The
highlights therefore follow scrolling, output and resizes with no help from the embedder.
`Terminal.setSearchCurrent({ linesFromBottom, col, length })` marks one match current. It is stated
from the bottom because an embedder that searched another copy of the buffer agrees with this one
about the bottom and nothing else. It is pinned to an absolute row when it is set, so output
growing the buffer leaves it on its text, and only if the needle really is at that spot: it returns
false (and paints nothing) otherwise, which is what a buffer that has not caught up looks like, so
the embedder can try again later. The pin records its row's text. History trimmed at the scrollback
cap shifts every retained row down and the WASM reports no count, and a replay rebuilds the rows;
so a pinned row that no longer reads the same is looked for within 4,096 rows either side (older
first) and re-pinned where it went, or the current match ends. It is never painted on text that is
not the needle. `onSearchHighlightChange` fires after a frame whose highlights changed (the spans,
not only the painted cells: `a` and then `aa` over `aa` paint the same cells as two matches and
then one), and `getSearchHighlights()` returns what the next frame paints (viewport row, start and
end column, current), for diagnostics.

Each row's text is built the way xterm.js's `translateToString(true)` builds it: a wide
character's spacer skipped, an unwritten cell a space, the unwritten tail trimmed, a grapheme
cluster as its full string. Rows are joined across soft wraps, matching is case-insensitive unless
asked otherwise, and overlapping occurrences count separately. Case folding never changes a
string's length (`foldSearchCase`: a character whose lowercase is longer, such as U+0130, is kept
as it is), so an offset in the folded text is an offset in the text. Those are the daemon
matcher's rules (`packages/daemon/src/term/search.ts`), so a current match stated as a
UTF-16 offset into its row's text is recognised among the matches found here, and every offset maps
back to the cell that shows it (a match after a wide character is painted on the right cells).

The selection is drawn over a match (the user's own act wins) and the match colours replace the
cell's own, as Ghostty draws them. `ITheme` gains `searchBackground`, `searchForeground`,
`searchSelectedBackground` and `searchSelectedForeground`; the defaults (`#f2d027` / `#000000`,
`#ff7a00` / `#000000`) carry their own foreground, so they read over light and dark themes alike.

Known limit: `ghostty_terminal_is_row_wrapped` answers for screen rows only (`buffer.ts` assumes
"not wrapped" for history for the same reason), so a wrap is known only where its continuation row
is on the screen. A needle straddling the wrap of a line further back in history is not painted as
an ordinary match. The current match is still painted there, because it is located from its own
anchor (and checked against the needle) rather than found by the scan. Re-pinning by row text
picks the nearest row that reads the same, so in output whose rows repeat exactly it can settle on
an identical copy of the row; nothing else is a candidate.
`IRenderable` gains three optional reads the layer uses when present (`isRowWrapped`,
`getScrollbackGraphemeString`, `getViewport`); `GhosttyTerminal` already had all three.

`render()` uses no optional chaining in the new code: the bundle hoists a temporary per optional
chain above the paint-suspend guard, which has to remain the method's first statement (§N24, and
`vendor-engine.test.ts`'s pattern for it).

This is TypeScript-only; the WASM is unchanged from `-kelpi.14`. Rebuilt with `pnpm vendor:build`
(it prints the four known `Bun` / `fs/promises` errors from `lib/ghostty.ts` and exits 0).
Regression coverage against the installed bundle and real WASM, over a 2D context that records its
paint calls, is `packages/client/src/terminal/search-highlight.wasm.test.ts`: `select()` with
history (selected text and painted cells), every visible match with nothing current, a long
history scrolled to the matches, the current match in its own colour on the daemon's row, following
a scroll and new output, clearing on close with the rows repainted, a soft wrap on screen, a match
after a wide character, a selection over a match, a current match across a wrap in history and a
stale anchor, the current match following its row across a real page trim (and ending when its row
is trimmed away), a match after U+0130, the change event when only the spans change, and parity
with the daemon's own emulator and matcher over the same bytes.

## Kelpi adaptation: focus preserves a panned terminal (`0.4.0-kelpi.15`, 2026-09-20)

The client now pans a mirrored owner grid inside a positioned host, which also contains the
engine's absolute IME textarea and preedit. Focusing that offscreen textarea with bare DOM
`focus()` scrolls the host to the terminal cursor before selection resolves its pointer cell.
Every DOM focus in `terminal.ts` and `selection-manager.ts` now uses `{ preventScroll: true }`,
including canvas clicks, phone taps, parent focus redirects, delayed focus, selection, and
clipboard fallback focus restoration. Focus still changes the caret and opens the phone
keyboard; it does not change the embedder's viewport. Public terminal `focus()` retains its API.

This is TypeScript-only; the `-kelpi.14` selection WASM/types and native patches are unchanged.
The bundles are rebuilt with `pnpm vendor:build`. The real-browser `terminal-mirrors-owner-grid`
scenario checks IME alignment after X/Y pans and focus/selection while the terminal cursor lies
outside the viewer, alongside the existing ownership and phone-pan checks.

## Kelpi adaptation: selection follows retained history (`0.4.0-kelpi.14`, 2026-09-19)

The original #170 remote Codex report has not been independently reproduced. Its remote copy
dispatch gate was already fixed by #226 and is unchanged here. The residual trim hypothesis does
reproduce against the installed `-kelpi.13` engine: at an 80×10 grid, write 1,100 numbered conversation
rows, scroll up 100 rows, Shift-drag rows 2–3, then write another 100 rows. The 1,178th line causes
the native engine to discard its oldest 589-row page. Both selected rows still exist, but the
JavaScript absolute indices now point past the buffer and `getSelection()` returns an empty
string. A larger output chunk can hide the trim behind a net increase in history length, so a
before/after length subtraction cannot fix it.

`ghostty-vt-selection.patch` adds two WASM exports to the pinned C adapter:
`ghostty_terminal_track_selection` installs the current endpoints as a native `Screen.selection`
with tracked `PageList` pins; `ghostty_terminal_read_selection` consumes their updated coordinates
and releases both pins, including on an inactive screen. This uses the native page manager's
existing trim accounting, not output-byte counting or content matching. Tracking runs only while
the JavaScript manager has endpoints, including a drag still in progress, and pins live only for
one synchronous `Terminal.writeInternal` call. If either pin is garbage, the screen changed, or
the terminal reset, the JavaScript manager clears the selection and its highlight. ED3 explicitly
clears a selection touching history before the native erase: `PageList.eraseRows` otherwise moves
erased pins to row zero without marking them garbage. Active-screen selections survive ED3.

The adversarial review also reproduced discarded endpoints remaining valid during row rotation:
on an 80×10 alternate screen, selecting `conversation-00001` and writing four more lines changed
Copy to `conversation-00004`. A primary scrolling region could instead repoint it outside that
region. The native `Screen` and `Terminal` additions clear selections touching a discarded row
before `eraseRow`/`eraseRowBounded`, including single-row screens. The insert/delete copy paths
(also used by colored-output scrolling and reverse scrolling) explicitly move surviving selection
pins and clear endpoints that leave the scrolling rectangle. Cursor, viewport and other tracked
pins retain their existing native behavior; no general `PageList` pin semantics are changed.

A further recheck reproduced a top-anchored partial region moving a selection on an unchanged
footer: with rows 1–8 scrolling in a ten-row terminal, one line feed changed Copy of row 10 to
row 9. `Screen.cursorScrollAbove` grows history and internally rotates the footer down one buffer
row, without moving its native pins. The patch records which selection endpoints are in that
footer before growth, then advances only those endpoints after either the single-page or
multi-page rotation. A garbage endpoint from history pruning still clears the entire selection.
Real-WASM tests cover both screens, page allocation and pruning, one or both endpoints in the
footer, colored output, batched line feeds, reverse scrolling, highlight coordinates and live Copy.

`clearSelection` now stops drag autoscroll and emits its change once; `deselect` does not emit a
second notification. Copy still pulls the live renderer on demand. Native selection tracking
does not change the pre-existing viewport pinning policy or the clipboard dispatch path.

Regression coverage is in `packages/client/src/terminal/selection-scrollback.wasm.test.ts` against
the installed bundle and real WASM, with real selection mouse listeners and fake canvas metrics.
`scripts/scenarios/terminal-selection-trim.mjs` drives Shift-drag and Cmd-C through a real private
Kelpi pane with mouse reporting enabled, crosses a trim boundary measured from the same engine,
and poisons a page-local clipboard sink after copy-on-select. The reporter's exact Codex session,
remote machine, and installed version remain unknown; passing these checks proves the trim fix,
not that this was the only cause of that report.

Rebuild with the existing pinned source/toolchain recipe below, applying the upstream WASM API
patch, `ghostty-vt-wrap-linkage.patch`, and then `ghostty-vt-selection.patch`. The upstream-only
baseline was reproduced byte for byte with Zig 0.15.2 before adding either local patch. Rebuild the
TypeScript bundle with `pnpm vendor:build` and commit the WASM, both bundles, declarations and
package version together (the existing file override does not need a lockfile change).

The shipped WASM is 426,515 bytes, SHA-256
`9269d2ad5e171d667180929979227375283e433031e563b2608a8e5fabd4ad9a`.
The bundle rebuild resolved Vite 4.5.14, vite-plugin-dts 4.5.4 and TypeScript 5.9.3.

## Kelpi adaptation: an erased row forgets it was wrapped (`0.4.0-kelpi.13`, 2026-09-11)

**This is a WASM change.** `-kelpi.1` through `-kelpi.12` were TypeScript-only and shipped upstream's
`ghostty-vt.wasm` untouched; this one patches libghostty-vt. The Zig diff lives beside this file
as `ghostty-vt-wrap-linkage.patch`, and the recipe that built it is the next section.

**The defect** (#165). After a pane had been narrow and was widened again, the bottom of a TUI's
screen came back as rows of fixed-length text fragments separated by blank runs. In the reported
screenshot every fragment was exactly 17 cells and the stride 26: Claude Code's diff frame as
drawn at ~26 columns (a 9-cell line-number gutter plus 17 text cells), with about seven of those
narrow rows glued side by side into each wide row. The green blocks and `73 +|` pieces inside the
"gaps" were that gutter.

The mechanism, reproduced against this engine in Node with no browser:

1. The pane shrinks: a window drag, a split, the sidebar or inspector opening, another client
   taking size ownership. Ghostty reflows: each wide row is split into several narrow rows, the
   tails flagged as wrap continuations.
2. The TUI answers SIGWINCH the way Ink and ratatui do: erase each row and rewrite the frame in
   place at the new width. Ink's `eraseLines(n)` (`ansi-escapes`) is `ESC[2K` + `ESC[1A` per row
   and a final `ESC[2K ESC[G`, so EVERY row on screen is erased with EL 2.
3. libghostty-vt leaves the wrap flags set on those rows, which now hold unrelated narrow content
   ending in a newline.
4. The pane widens. Ghostty reflows again and appends every flagged row to the row above it:
   `17 chars, 9 blank, 17 chars, 9 blank …` across the full width.

**Why the flag survived.** Ghostty models soft wrap with two flags per row, `wrap` ("continues
onto the next row") and `wrap_continuation` ("is the continuation of the previous row"), and
`Terminal.eraseLine` (`src/terminal/Terminal.zig:2102`) handled them like this:

| mode | sequence | what upstream did |
|---|---|---|
| `.right` | `ESC[K` / `ESC[0K` | `cursorResetWrap()`, clears the FORWARD half only |
| `.left` | `ESC[1K` | nothing |
| `.complete` | `ESC[2K` | **nothing**, under the note *"it seems like complete should reset the soft-wrap state of the line but in xterm it does not"* |

`Screen.cursorResetWrap` (`src/terminal/Screen.zig:1187`) clears `row.wrap` on the cursor row and
`row.wrap_continuation` on the row below, and clears the trailing spacer head. It never touches
the cursor row's own `wrap_continuation`, i.e. the link from the row ABOVE into this row. So even
`ESC[K` at column 0 left the backward half standing, and `ESC[2K` left both.

Both halves matter to `PageList`'s column reflow, which believes the flags over the cells:

- `PageList.ReflowCursor.reflowRow` (`src/terminal/PageList.zig:1028`) continues the PREVIOUS
  logical line rather than starting a new one for any source row carrying `wrap_continuation`,
  and copies the flag forward as it goes (`:1101-1104`). That is the glue.
- the same function drops a BLANK row outright when it is flagged as a continuation
  (`src/terminal/PageList.zig:1084`, `if (!src_row.wrap_continuation) { self.new_rows += 1; }`),
  so a single `ESC[2K` in the middle of a wrapped run makes that row vanish on the next widen and
  shifts everything below it up a line. That is the second, quieter half of #165.

**Why xterm is the parity target, and why upstream's note is wrong for this app.** The note holds
for xterm(1). It does not hold for the xterm.js lineage, and `@xterm/headless` is the emulator the
daemon runs as the AUTHORITATIVE screen (`packages/daemon/src/term/service.ts`), so xterm.js is
what this engine has to agree with or the daemon's buffer and the client's canvas diverge, which
is exactly what #165 is: `kelpi pane capture` read clean while the client painted garbage.
xterm.js has only the backward flag, `BufferLine.isWrapped`, and clears it on an erase from column
zero. From `@xterm/headless@6.0.0`, `lib-headless/xterm-headless.js`:

```js
eraseInLine(e,t=!1){switch(this._restrictCursor(this._bufferService.cols),e.params[0]){
  case 0:this._eraseInBufferLine(this._activeBuffer.y,this._activeBuffer.x,this._bufferService.cols,0===this._activeBuffer.x,t);break;
  case 1:this._eraseInBufferLine(this._activeBuffer.y,0,this._activeBuffer.x+1,!1,t);break;
  case 2:this._eraseInBufferLine(this._activeBuffer.y,0,this._bufferService.cols,!0,t)}…}

_eraseInBufferLine(e,t,s,i=!1,r=!1){const n=…;n.replaceCells(t,s,…,r),i&&(n.isWrapped=!1)}
```

`clearWrap` is `(x === 0)` for EL 0, `false` for EL 1, `true` for EL 2, and it is the BACKWARD
flag it clears. The daemon's emulator additionally never rewraps on a column change at all (its
`NO_REFLOW` policy), so the two VTs could only ever be reconciled by the settled-resize replay;
the reporter saw the garbage as a steady state, so that backstop was not enough.

**The fix.** A new `Screen.cursorResetWrapFull` breaks BOTH halves of the cursor row's linkage:
`cursorResetWrap` for the forward half, then `row.wrap_continuation = false` here and
`row.wrap = false` on the row above, plus the spacer head that row may carry for a wide character
split across the boundary. `Terminal.eraseLine` calls it from ONE arm, `.complete` (EL 2). Because
the backward half returns immediately unless the row actually IS a continuation, the only rows
this can affect are ones a reflow linked up itself.

**What this deliberately does NOT cover**, and the EL 0 trade-off, which is the important one:

- **EL 0 at column 0 (`CR` + `ESC[K`) keeps upstream's forward-only reset.** xterm.js clears its
  wrap flag there too (`clearWrap = (x === 0)`), an earlier draft of this patch matched it, and
  that draft was WRONG, because xterm.js never reflows and this engine does. `CR` + `ESC[K` +
  rewrite is how a progress bar, a spinner or a status line redraws the tail of a line it has
  already printed, and when that line has soft-wrapped the row it lands on is a continuation row.
  Breaking the backward linkage there tears the logical line on the next widen, and keeping EL 0
  forward-only means this engine still rejoins it. Measured on this wasm: `0123456789ABCDEF` at 10
  columns, then `CR ESC[K ABCDEF`, then a widen to 30 columns gives `0123456789ABCDEF` here and on
  upstream, and gave `0123456789` + `ABCDEF` with the EL 0 arm in. Pinned by a real-wasm case in
  `vendor-engine.test.ts` and a Zig case in the patch.

  **Two things that does NOT mean, because the bullet above reads stronger than the truth.**

  *It is not "the progress-bar case is handled".* The same idiom spelled with EL 2 still tears,
  and EL 2 ignores the cursor column, so either ordering does it: `CR ESC[2K` and `ESC[2K CR` both
  come back as `0123456789` + `ABCDEF` after the widen, where upstream rejoined. That spelling is
  not exotic: it is `ansi-escapes`' `eraseLine`, hence most Node spinners including `ora`. It is
  also CORRECT on the grounds this whole patch rests on. `@xterm/headless` clears `isWrapped` for
  EL 2, and `addon-serialize` emits the two halves as two rows, so after this change the client and
  the authoritative screen finally AGREE about that line; tearing in both is better than tearing in
  one. Measured on the daemon's own emulator: `isWrapped(row1)` goes `true` to `false`, and the
  snapshot is `"0123456789\r\nABCDEF"`.

  *And the EL 0 rejoin does not survive a replay.* It is a live-engine-only property. The daemon's
  emulator clears `isWrapped` for EL 0 at column 0 as well (`clearWrap = (x === 0)`) and serialises
  the halves as two rows there too, so the next settled-resize replay re-tears the line on the
  client anyway. So state this non-change for what it is: a knowing divergence from the
  authoritative screen that happens to match upstream ghostty, costs nothing, and PRE-DATES this
  patch. It is kept because #165 does not need it (Ink's `eraseLines()` and ratatui/crossterm's
  `Clear(CurrentLine)` are both `ESC[2K`, so the `.complete` arm alone closes the reported bug) and
  because taking it would make the live engine worse between replays for no gain.
- **EL 1 (`ESC[1K`, `.left`) is untouched, and so is `ESC[1J`.** ED `.above` delegates its cursor
  row to `eraseLine(.left)`, so it does NOT inherit this fix. xterm.js DOES clear the flag for its
  EL 1 and ED 1, so this is the same kind of divergence, with the same replay caveat as EL 0: an
  erase that leaves the right-hand side of the row standing has not emptied the row, and the rows
  below are still its continuation.
- **`ESC[J` (ED `.below`) gets it only through its bulk clear.** Its cursor row goes through
  `eraseLine(.right)`, which per the first bullet is forward-only. The rows BELOW the cursor go
  through `Screen.clearRows`, whose UNPROTECTED branch resets every row flag
  (`row.* = .{ .cells = cells_offset }`, upstream `src/terminal/Screen.zig:1317`). Its protected
  branch does not: it restores `row.cells` and leaves the flags alone on purpose
  (upstream `src/terminal/Screen.zig:1310-1314`, "We need to preserve other row attributes since
  we only cleared unprotected cells"), so `ESC[?J` leaves wrap linkage standing exactly as before.
- **DECSEL `ESC[?2K` on protected cells erases nothing and still breaks the linkage.** So the
  `cursorResetWrapFull` line "a row erased from column 0 keeps nothing of what it held" is not
  true on that path. It is deliberate xterm.js parity: `_eraseInBufferLine` applies `clearWrap`
  OUTSIDE its `respectProtect` branch, so xterm.js clears `isWrapped` for `ESC[?2K` as well.
- **A row that is OVERWRITTEN with no erase at all keeps its stale linkage.** There is no hook for
  it that is not worse than the defect: the engine tracks no per-row write coverage, and the only
  cheap signal ("a print landed at column 0 and did not come from `printWrap`") would break
  legitimate soft wrap for any app that redraws a long wrapped line with a bare `\r`. xterm.js has
  the same hole (nothing in its print path touches `isWrapped`), so closing it here would reopen
  the divergence this patch exists to close. The settled-resize replay
  (`packages/daemon/src/ws/streams.ts`) remains the backstop for that case.

**Verification.** The repro is two scenarios driven straight at the wasm through the public
`Ghostty` constructor (see #165 for the script). Against `-kelpi.12`'s wasm
(`d6f0326f…`), scenario A's widen produced

```
  |   75 +| xxxxxxxx…xxx   73 +| code line no 73 co                                  ntinues here and
  |         wraps at seventee   74 +| code line no 74 co                                  ntinues …
```

and scenario B left an `ESC[2K`'d row blank but still reporting `isRowWrapped` true. Against
`-kelpi.13`'s wasm (`7de61fbc…`) scenario A's widen is the frame as painted, one repainted row per
screen row, and scenario B's erased row reports unwrapped and survives the widen as a blank row
instead of being swallowed.

Six cases in `packages/client/src/terminal/vendor-engine.test.ts` hold it, in two kinds.

FOUR run the real wasm, the first cases in that file to do so rather than grep the bundle (a
marker string cannot see inside a 413 KB binary): the `ESC[2K` flag itself, the whole
shrink/repaint/widen gesture, the previous row's spacer head for a wide character split across the
boundary, and the `CR ESC[K` tail redraw that must NOT tear.

TWO load no wasm at all: they hash the wasm inlined in each built bundle, and in the installed
copy, against the one on disk. Those are the ones that guard a re-vendored engine, for the reason
in the guard section below.

Run against four artifacts to show each is discriminating:

| artifact | what fails |
|---|---|
| upstream `d6f0326f…` wasm AND upstream dist (a consistent pre-fix tree) | the three `ESC[2K` behavioural cases: the flag, the gesture, the spacer head |
| upstream `d6f0326f…` wasm with the NEW dist (wasm swapped alone) | those three PLUS both hash cases, five in all |
| the EL 0 draft `ac5a47ce…` | the `CR ESC[K` tail-redraw case only |
| patched wasm behind a STALE dist (the state this change nearly shipped) | both hash cases only, and nothing else |
| the shipped pair | nothing: 6/6 |

Ghostty's own libghostty-vt suite is the guard on the other side, and the patch adds three cases
to it (in `Terminal.zig`, carried in the `.patch`) because no upstream test reaches the new code:
"Terminal: eraseLine resets wrap" erases row 0, which is never a continuation, so
`cursorResetWrapFull`'s `if (!page_row.wrap_continuation) return;` takes the early exit and the
`up(1)` arithmetic is never executed. The new cases erase a CONTINUATION row instead, cover the
wide-char spacer head, and pin the EL 0 non-change. They matter more than they look: the shipped
artifact is `ReleaseSmall`, which compiles the page integrity assertions out, so this suite (Debug,
runtime safety on) is the only place that pointer work is checked at all.

`zig build test-lib-vt --summary all` reports `23/23 steps succeeded; 2800/2822 tests passed; 22
skipped` (was `2794/2816` before the three new cases, which run in each of the two test binaries),
so no upstream test depended on EL 2 keeping a row's wrap flags. Reverting the `.complete` arm with
the tests in place fails both new linkage cases (`expected .narrow, found .spacer_head`), so they
are not null guards. That suite builds for the host, not wasm; it is a correctness check on the
Zig, not on the shipped artifact.

- **Rebuild sanity**: `ghostty-vt.wasm` is **423,289 bytes**,
  `sha256 7de61fbc80d6e2a2ea74c241e22f41eca77ca2fd5a7885acd1e2789b4e49233f` (was 423,045 /
  `d6f0326f1874ad2ce9f289e3a4a0c5f3507d4cb38d8747e4b287def470a0c60a`), copied to both
  `ghostty-vt.wasm` at the root and `dist/ghostty-vt.wasm`. **The TypeScript dist had to be
  rebuilt on top of it** even though nothing in `source/` changed, for the reason in the next
  section: the bundle INLINES the wasm. `dist/ghostty-web.js` is **709.40 kB** as vite reports it
  (was 709.08 kB at `-kelpi.12`, and the whole of that delta is the binary), `ghostty-web.umd.cjs`
  **649.19 kB** (was 648.86 kB).

## `ghostty-vt.wasm`: the Zig half, and how to rebuild it

Up to `-kelpi.12` this section did not need to exist: the wasm was byte-identical to the npm
package and "there is no Zig toolchain here" was the whole story. `-kelpi.13` changed that, so here
is the pipeline, verified end to end. Built UNPATCHED first, it reproduces the shipped `0.4.0`
wasm **byte-identically** (`d6f0326f…`), which is how we know the toolchain, the source pin and
the flags are the same ones `coder/ghostty-web` published.

The inputs, all three of which matter:

| input | value | where it comes from |
|---|---|---|
| `ghostty-web` | tag `v0.4.0` = `9e4e126` | `github.com/coder/ghostty-web` |
| ghostty | `5714ed07a1012573261b7b7e3ed2add9c1504496` | that tag's `ghostty` submodule pointer (`git ls-tree v0.4.0 ghostty`) |
| Zig | **0.15.2** | `flake.nix` pins `zigpkgs."0.15.2"`; ghostty's `build.zig.zon` says `.minimum_zig_version = "0.15.2"` |

Use the tag's patch, not `main`'s: `patches/ghostty-wasm-api.patch` grew 202 lines between
`v0.4.0` and `ghostty-web`'s `main` (#180 among others) while the submodule pointer stayed the
same, so building with `main`'s patch would NOT reproduce the published `0.4.0` wasm.

```sh
SCRATCH=/tmp/gvt                                   # anywhere outside this repo
git clone --depth 50 https://github.com/coder/ghostty-web.git "$SCRATCH/ghostty-web"
cd "$SCRATCH/ghostty-web" && git checkout v0.4.0

# the submodule, at the commit the tag pins (a full clone is ~1 GB; this is ~100 MB)
rmdir ghostty && mkdir ghostty && cd ghostty && git init -q .
git remote add origin https://github.com/ghostty-org/ghostty.git
git fetch --depth 1 origin 5714ed07a1012573261b7b7e3ed2add9c1504496
git checkout -q FETCH_HEAD

# ghostty-web's own WASM API patch, then ours. `scripts/build-wasm.sh` does the first one and
# then reverts it; we apply both by hand so the tree can be rebuilt and diffed.
git apply ../patches/ghostty-wasm-api.patch        # warns about trailing whitespace; fine
git apply <repo>/vendor/ghostty-web-patched/ghostty-vt-wrap-linkage.patch
git apply <repo>/vendor/ghostty-web-patched/ghostty-vt-selection.patch
git apply <repo>/vendor/ghostty-web-patched/ghostty-vt-screen-row-wrap.patch   # after the selection patch

zig build lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall   # ~20 s cold, ~3 s warm
cp zig-out/bin/ghostty-vt.wasm <repo>/vendor/ghostty-web-patched/ghostty-vt.wasm
cp zig-out/bin/ghostty-vt.wasm <repo>/vendor/ghostty-web-patched/dist/ghostty-vt.wasm

# NOW REBUILD THE TYPESCRIPT DIST ON TOP OF IT. Not optional: see the warning below.
# Follow the `source/` recipe with the NEW wasm at the build-tree root, then:
cd <repo> && pnpm install                          # re-materialises the file: override
```

### A NEW WASM IS NOT SHIPPED UNTIL THE DIST IS REBUILT ON TOP OF IT

This is the trap that nearly shipped `-kelpi.13` as a no-op, and it is invisible to every test that
loads `ghostty-vt.wasm` off disk.

`source/lib/ghostty.ts` resolves the engine with `new URL('../ghostty-vt.wasm', import.meta.url)`.
Vite, building a LIBRARY, cannot know what URL that will have at runtime, so it inlines the file it
finds at the build-tree root into the bundle as a `data:application/wasm;base64,…` URI. That is why
the `source/` recipe says the wasm "must sit at the ROOT". `Ghostty.load()` then walks its candidate
paths with that data URI FIRST, and the client's own build emits no `.wasm` asset at all, so in the
app the data URI is the ONLY engine that ever runs. The `ghostty-vt.wasm` beside `dist/` is an
unreachable fallback.

So: **rebuild the wasm, then rebuild the dist with that wasm at the build-tree root, then
`pnpm install`.** A dist built before the wasm carries the old engine no matter what is on disk.

Check it, do not assume it:

```sh
node -e '
const fs=require("fs"), c=require("crypto");
const sha=b=>c.createHash("sha256").update(b).digest("hex");
const disk=sha(fs.readFileSync("vendor/ghostty-web-patched/ghostty-vt.wasm"));
for (const f of ["vendor/ghostty-web-patched/dist/ghostty-web.js",
                 "vendor/ghostty-web-patched/dist/ghostty-web.umd.cjs",
                 "packages/client/node_modules/ghostty-web/dist/ghostty-web.js"]) {
  const m=/data:application\/wasm;base64,([A-Za-z0-9+\/=]+)/.exec(fs.readFileSync(f,"utf8"));
  if (!m) throw new Error("Missing embedded WASM: " + f);
  const b=Buffer.from(m[1],"base64");
  if (sha(b)!==disk) throw new Error("Stale embedded WASM: " + f);
  console.log("ok", sha(b), b.length, f);
}'
```

Two cases in `packages/client/src/terminal/vendor-engine.test.ts` do exactly this in CI, for both
bundles and for the installed copy. They are the real refresh guard: with a patched wasm on disk and
a stale dist, every other case in that file still passes.

Note what they now are: since #6 the bundle is tracked (see the `source/` section), so those two
cases compare a tracked artifact and the copy pnpm installed from it against the tracked wasm, and
they run on a fresh clone rather than only on a machine that has built the vendor dir. The guard is
therefore as present as the repo itself, which is the point of tracking the bundle. What it still
cannot see is a `source/` edit committed without a rebuild: the bundle and the wasm would agree
with each other and with the tree, and only the missing rebuild would be wrong.

The `zig build` line is lifted verbatim from `scripts/build-wasm.sh`: `ReleaseSmall`, not
`ReleaseFast`, and the target is `wasm32-freestanding`. Do not run `npm run build` in
`ghostty-web`: it shells out to `bun` and rebuilds both halves.

Notes for the next person:

- **Check the unpatched build first.** `zig build` with only `ghostty-wasm-api.patch` applied must
  produce `d6f0326f1874ad2ce9f289e3a4a0c5f3507d4cb38d8747e4b287def470a0c60a`. If it does not,
  stop: something about the toolchain or the pins has moved, and nothing built after that point
  can be compared to what shipped.
- Zig pins tightly. 0.15.2 is what both `flake.nix` and ghostty's `minimum_zig_version` ask for; a
  different Zig will at best produce a different binary and at worst refuse to build. Download the
  matching release into a scratch directory rather than moving the system toolchain.
- `ghostty-vt-wrap-linkage.patch` touches only `src/terminal/Screen.zig` and
  `src/terminal/Terminal.zig`, neither of which `ghostty-wasm-api.patch` touches, so the two are
  independent and either order applies.
- The wasm is the one artifact `source/` does not carry, and it IS in git here, so a refresh can
  always diff against what is checked in.

## Kelpi adaptation: a disposed terminal is garbage (`0.4.0-kelpi.12`, 2026-09-10)

**The defect.** Every terminal pane in a long-running window went to *terminal renderer failed
to start* at once, Retry included:

```
RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance
```

V8 reserves a guard region of several GiB of address space per WASM memory and caps the total
per process, so on the order of a hundred live memories is the ceiling. Since `-kelpi.10` every
terminal instantiates its own, which is fine for the dozen the mount policy keeps alive — and
fatal if disposed terminals are never collected. Measured in a sandbox (three workspaces of six
panes, swapped in a loop, counted with `Runtime.queryObjects(WebAssembly.Memory.prototype)`
after `HeapProfiler.collectGarbage`): 38 live memories after the first visit, +18 per round of
three swaps with never more than 6 renderers mounted, and the error above at 110–123 after
twelve to fifteen swaps.

**The retainer**, from a heap snapshot at that point, was the same for all 123 memories:

```
HTMLDocument → RegisteredEventListener → V8EventListener → closure
  → (this) SelectionManager → .wasmTerm → GhosttyTerminal → .memory
```

`SelectionManager.attachEventListeners` registered an anonymous `document.addEventListener(
'mousedown', …)` to remember where a click started, and `dispose()` — which does remove its
`mouseup`, `mousemove` and `click` document listeners — never removed it. Upstream `0.4.0` has
the same listener. With `document` holding the manager, and the manager holding the Terminal,
its canvas, textarea and WASM handle, every terminal ever opened stayed reachable: a slow DOM and
JS leak before `-kelpi.10`, a hard ceiling after it. Excluding document listeners from the
retainer graph leaves 122 of the 123 memories unreachable; the one left is `init()`'s shared
instance, which is meant to live.

**The fix.** The handler is bound into `boundDocumentMouseDownHandler`, beside the three that
already were, and `dispose()` removes it and drops `mouseDownTarget`. Nothing else changes: the
same callback, the same event, the same target. Re-measured on the same protocol the count now
tracks the mounted renderers instead of history.

- **Rebuild sanity**: `dist/ghostty-web.js` is **709.08 kB** as vite reports it (was 708.77 kB
  at `-kelpi.11`), built from `source/` with the documented recipe.

## Kelpi adaptation: output never moves a scrolled viewport (`0.4.0-kelpi.11`, 2026-09-10)

**The defect.** Scrolling up in a long, running codex session jittered up and down and kept
pulling back to the bottom; the only way to make it stop was to scroll all the way to the hard
bottom. Upstream's `writeInternal` ended with:

```ts
// Phase 2: Auto-scroll to bottom on new output (xterm.js behavior)
if (this.viewportY !== 0) {
  this.scrollToBottom();
}
```

Every write while scrolled up snapped the viewport to the bottom. That is not xterm.js's
behaviour (it stays at the bottom only if it was already there) and it is not Ghostty's (output
never moves a scrolled viewport; `scroll-to-bottom` is a keypress rule). A TUI that repaints its
status line several times a second — codex's spinner — therefore yanked the viewport down on
every frame, and the smooth-scroll animation still heading for the user's wheel target pulled it
back up between frames: the jitter, ending only when the target was the bottom itself.

**The fix.** `viewportY` counts lines up from the bottom, so simply not snapping would let the
text drift upward under the reader as scrollback grows. `writeInternal` now measures the
scrollback length before and after the write — only while scrolled up, so the at-bottom path
pays nothing — and `pinViewportAcrossGrowth` shifts the offset (and a running animation's
target) by the growth, announcing the move through `onScroll` like any other so a host mirroring
the offset is not left stale. A keystroke scrolls to the bottom (`scrollOnUserInput`, default
`true`, the option xterm.js has and Ghostty's default), which upstream never did; mouse reports
do not travel that path in this app (`packages/client/src/terminal/mouse.ts` sends them itself).

**Known limit.** Past the scrollback cap the length stops growing while lines still roll off the
top, and the WASM exposes no counter for that, so under very heavy output at the cap the pin
drifts by those lines. Far smaller than the defect, and noted so it is not mistaken for it.

- **Rebuild sanity**: `dist/ghostty-web.js` is **708.77 kB** as vite reports it (was 707.85 kB
  at `-kelpi.10`), built from `source/` with the documented recipe.

## Kelpi adaptation: one WASM instance per terminal (`0.4.0-kelpi.10`, 2026-09-09)

**The defect.** Two long-running `codex` panes came up as *terminal renderer failed to start*
after a couple of workspace swaps, Retry never brought them back, and only a reload did. Driven
against the same daemon from a headless Chromium at the desktop's 2× scale, the cause was in the
renderer console (the shell log did not carry it — it does now):

```
[kelpi] terminal renderer died for pane 7A89FA6B… (attempt 1/3) - rebuilding on a fresh engine
RuntimeError: memory access out of bounds
    at wasm://wasm/0019d216:wasm-function[162]:0xf837
    …
    at U.write (ghostty-web-….js)
```

A WASM trap inside libghostty-vt's `ghostty_terminal_write`, mid-replay, on a remount. Not the
bytes: the pane's 91 042-byte replay frame, captured off the socket, writes cleanly into a fresh
terminal at the same 90×46 grid — sixty create/write/free cycles in Node, and a brand-new
terminal on the very heap that had just trapped, in the same page. It is the **heap**: the shared
instance after enough siblings had been created, resized and freed around this one. That is the
same precondition N24 documented (`-kelpi.6`: garbage cells after a sibling's free) — this time the
corrupted storage is read by the parser rather than the painter, and the wasm traps.

Which is also why the retry budget could not help. The client's rebuild is "a fresh engine", and it
was: a fresh `Terminal` **on the same instance**, writing the same replay into the same
corrupted heap. Three attempts, three traps, placeholder. `-kelpi.9` moved each *replay reset*
onto a fresh instance; the terminal a pane is BUILT on still came from `init()`'s shared one.

**The fix.** `Ghostty.createTerminal` instantiates the retained compiled module per terminal
(`createTerminalOnThisInstance` is the pre-`kelpi.10` body, kept for the `resetForReplay`
closure and for a `new Ghostty(instance)` caller with no module to instantiate from). The
shared instance stays for what is genuinely shared — the key encoder — and no two VTs share a
heap, so nothing a sibling does can reach this terminal's storage, and a retry really is a fresh
engine. Instantiation of an already-compiled module is synchronous and takes a millisecond; a
fresh instance starts at 1.19 MiB (19 pages, unbounded maximum), and it is garbage with its
terminal once `free()` drops the last reference.

**Measured** on the two panes that reproduced it, same daemon, same page protocol (reload, then
20 workspace swaps between the codex workspace and a one-pane one at 2× scale), engine patched at
runtime through Chromium's request interception to instantiate per terminal:

| engine | swaps | traps | panes left on the placeholder |
|---|---|---|---|
| one shared heap (`-kelpi.9` behaviour) | 20 | 5 (× 3 attempts each) | 1 |
| one heap per terminal | 20 | 0 (104 instances created) | 0 |

Not addressed here: libghostty-vt's own defect (the wasm is still byte-identical to npm
`ghostty-web@0.4.0`), and the engine's unmanaged `requestAnimationFrame`s (the scrollbar
fade and the "next frame" helper), which keep a disposed `Terminal` alive until the frame
fires — forever in a page with no frame clock, one frame in a visible window. Cosmetic, noted.

- **Rebuild sanity**: `dist/ghostty-web.js` is **707.85 kB** as vite reports it, built from
  `source/` with the documented recipe (`pnpm install` + `npx vite build`, wasm copied into
  dist); the build prints the four known `Bun` / `fs/promises` errors and exits 0.

## Kelpi adaptation: replay storage (`0.4.0-kelpi.9`, 2026-09-09)

Repeated pane resizes could append old service-selection output to current lines and prompts,
including prompts printed later by Enter. The daemon's snapshot remained correct. The pinned
Ghostty allocator assumes newly allocated pages are zeroed: see
[PageList initialization](https://github.com/ghostty-org/ghostty/blob/5714ed07a1012573261b7b7e3ed2add9c1504496/src/terminal/PageList.zig#L341-L344).
Its release WASM build instead uses Zig's allocator, which
[reuses freed page slots](https://github.com/ziglang/zig/blob/0.15.2/lib/std/heap/WasmAllocator.zig#L159-L164).
RIS frees excess history pages, so later snapshot writes could receive those old cells again.

`Ghostty` now retains its compiled module. `GhosttyTerminal.resetForReplay()` creates a fresh
instance from that cached code and adopts its VT storage, retaining dimensions, terminal config,
and JavaScript object identity. Selection and buffer readers remain attached to the same wrapper;
viewport and grapheme caches are invalidated. The host clears selection and any pending scroll
animation without replacing its canvas or input handler. Direct `new Ghostty(instance)` callers
can pass the compiled module as a second argument; without it, `resetForReplay()` returns false
and leaves the existing terminal intact.

The client invokes this reset for both mounted and queued attach replays, and holds resize paint
until all snapshot chunks have arrived. The WASM binary is unchanged. Regression coverage in
`packages/client/src/terminal/renderer-replay.test.ts` uses the shipped WASM and real daemon
snapshots, including long history, repeated grow/shrink cycles, and subsequent Enter output.

## Base

- Upstream: https://github.com/coder/ghostty-web at tag `v0.4.0`
- `ghostty-vt.wasm`: rebuilt from source at `-kelpi.13` and NO LONGER byte-identical to the npm
  `ghostty-web@0.4.0` package. Up to `-kelpi.12` it was (`d6f0326f…`, the patches were
  TypeScript-only); `-kelpi.13` carries a libghostty-vt patch, so the binary is ours
  (`7de61fbc…`), and the bundle that inlines it is ours with it. The diff is `ghostty-vt-wrap-linkage.patch` beside this file and the build
  recipe, which reproduces `d6f0326f…` byte-identically when run WITHOUT that patch, is under
  "`ghostty-vt.wasm`: the Zig half, and how to rebuild it".
- Built with the repo's own `vite build` (bun unavailable; `pnpm install` + `npx vite build`,
  wasm copied beside/into dist as `build:wasm-copy` does)

## Patches carried

1. **PR #120** — "fix: Korean/CJK IME composition events not captured" (fixes upstream #119).
   Composition listeners move to the hidden textarea, `contenteditable` is removed from the
   container, focus routes to the textarea, composition preview chip, and the wide-character
   continuation-cell fix in selection-manager (CJK copy spacing).
2. **PR #159** — "refactor(input): route every keydown through the Ghostty encoder".
   Deletes the printable/special-key fast paths; every keydown goes through ghostty's WASM key
   encoder with a per-option cache (Home/End honor DECCKM, Shift+Enter emits the fixterms
   sequence as native ghostty does).

## Local adaptations (v0.4.0 lacks parts of the PRs' base)

- **inputElement bridge**: v0.4.0's `InputHandler` does not know its textarea. Added a
  `private inputElement` member + optional constructor parameter; `terminal.ts` passes
  `this.textarea`.
- **beforeinput bridge + keydown dedupe**: upstream main forwards textarea-inserted text via a
  `beforeinput` listener with 100ms keydown dedupe; v0.4.0 has neither, and PR #120 depends on
  them once focus lives on the textarea. Minimally ported (`handleBeforeInput`,
  `recordKeyDownData`, `lastKeyDownData/Time`, `BEFORE_INPUT_IGNORE_MS`), `insertText` only.
- **Printable fallback for code-less key events**: PR #159 drops any keydown whose
  `KeyboardEvent.code` is unmapped. Synthetic keyboards (CDP without `code`, some mobile IMEs)
  send none. When `code` fails to map and no ctrl/meta/alt is held, a single-Unicode-scalar
  `event.key` is emitted directly (upstream 0.4.0's old behavior for exactly these events).
- **Composition-terminator hardening**: `processPendingKeyAfterComposition` only replays
  single-character keys; a composition ended by a named key (e.g. "Enter") would otherwise
  write the literal key name to the PTY.
- **PR #120's upstream-main-only context dropped**: the engine mouse listeners and
  `shouldIgnoreCompositionEnd` referenced by the PR's surrounding context do not exist at
  v0.4.0 and were not introduced (Nex does its own mouse reporting client-side).
- **PR #159's upstream-main-only fields dropped**: the paste/beforeinput/composition dedupe
  field block from newer main was not taken wholesale; only `syncedEncoderOptions` and the
  reused `TextDecoder` (plus the dedupe trio above).

## Kelpi adaptation: caret-anchored IME (`0.4.0-kelpi.2`, 2026-08-21)

PR #120 made composition *arrive*; it did not put it anywhere sensible. Both of the elements a
CJK user reads while typing were pinned to the engine **container**:

- the hidden `<textarea>` at `left:0; top:0`, 1×1 — and that box is what the browser hands the
  OS as the composition rect, so the input method's candidate window opened at the pane's
  top-left corner however far down the screen the caret was;
- the preedit at `top:4px; right:4px` as an amber `조합중: …` chip, i.e. the user's own
  in-flight text displayed at the opposite corner from where it was going to land.

`0.4.0-kelpi.2` moves both onto the cursor cell, xterm.js-style, in `lib/terminal.ts`:

- **`syncImeCaret(cursorX, cursorY)`** — called once per rendered frame from the render loop
  with the cursor the renderer just drew, and it returns after four number comparisons unless
  the cell box actually changed. The render loop rather than `onCursorMove` on purpose: that
  event only fires on a row change, so it misses ordinary typing along a row, and it never fires
  on a resize (which changes the cell box without moving the cursor). The box is computed in the
  coordinate space the absolutely-positioned textarea and preedit share — `canvas.offsetLeft/Top`
  plus `cursor × cell`, both resolved against the same containing block — so an embedder whose
  canvas does not sit at the container's origin (Nex pads the pane by 2px for its focus ring)
  still anchors exactly. `viewportY` is added in and the result is clamped to the canvas, so a
  scrolled-back terminal keeps the candidate window inside the pane instead of floating it over
  the surrounding app.
- **The textarea is sized to the cell** (`width/height/fontSize/lineHeight`), not left 1×1: some
  IMEs read a 1px box in a cell's corner as the corner of the pane. It is also
  `pointer-events: none` now — it sits under the pointer whenever the pointer is over the caret,
  and a hit-test it stole from the canvas would break selection drags that start there. Focus is
  routed programmatically (canvas `mousedown` → `textarea.focus()`), so nothing is lost.
- **The preedit is marked text at the caret** — `data-ime-preedit`, the terminal's own font at
  the terminal's own cell height, painted on the theme background over the cells it is about to
  fill, under a solid underline ~10% of a cell thick (macOS marked text). `updatePreedit()`
  applies the *same* cached caret box the textarea uses, so the two can never point at different
  cells, and a long preedit near the right edge is shifted left only as far as it overflows the
  canvas.
- **It cannot outlive its composition**: `compositionstart` / `compositionupdate` /
  `compositionend` and `blur` all route through one `setPreedit(text)` with `''` as the cleared
  state, and clearing removes the text as well as hiding the element.

The `조합중:` label is gone with the chip — the preedit now shows the in-flight string alone,
which is what marked text is.

Not addressed here, and still open: nothing reports a caret rect to the *OS* beyond the textarea
box (that is the browser's job and it is what the box exists for), and modifier press/release
(TERM-030) remains unimplemented — the bundle still registers zero `keyup` listeners.

## Kelpi adaptation: `allowTransparency`, honoured (`0.4.0-kelpi.3`, 2026-08-25)

`ITerminalOptions.allowTransparency` has existed since v0.4.0. It was read once, into
`baseOptions` (`lib/terminal.ts:162`), and then never again: the renderer was constructed
without it and every paint of the DEFAULT background was an opaque
`fillStyle = theme.background; fillRect(…)`. So an embedder that painted a translucent fill
behind the canvas — the entire purpose of the option — still got a solid terminal.

That is the engine half of **N17**: a Nex sandbox seeded with `background-opacity = 0.85`
showed zero bleed-through on a terminal pane. The window was created transparent, the DOM
carried the alpha, and the canvas painted over all of it.

`-kelpi.3` makes the option mean what it says, in `lib/renderer.ts`:

- **`paintDefaultBackground(x, y, w, h)`** — one seam for the four places that used to write
  `fillStyle = theme.background; fillRect(…)`: `resize()`, `renderLine()`, `clear()` and the
  scrollbar's clear strip. With the option OFF it is literally those two statements. With it on
  the rectangle is `clearRect`ed, and the canvas has always been
  `getContext('2d', { alpha: true })`, so the element behind it shows through. **Clearing, not
  filling with an `rgba()`** — these rectangles are repainted per frame and per line, and a
  translucent fill would COMPOUND, darkening a cell towards opaque the longer it sat there.
- **`isDefaultCellBackground(r, g, b)`** — upstream decides "this cell has no background of its
  own" by `(0, 0, 0)`, which holds only when the WASM terminal was configured without a
  `bgColor`. Nex configures one (the ghostty `background` key), and every untouched cell then
  reports *that* colour, so pass 1 filled every cell opaquely and the cleared line underneath
  was never seen. Under `allowTransparency` a cell whose background IS the theme background
  counts as default too. `defaultBackgroundRGB` caches the components and `setTheme` refreshes
  it alongside the palette.
- `lib/terminal.ts` passes `this.options.allowTransparency` into the `CanvasRenderer`.

Text is untouched: glyphs, explicit `SGR 48` cell backgrounds, selection and cursor all still
paint opaque, which is what ghostty's own `background-opacity` does — it dims the background,
never the characters.

The honest edge, stated where the code makes it: an application that sets a cell's background
EXPLICITLY to the exact theme background becomes translucent there rather than opaque. Nothing
on screen can tell those apart except the desktop behind the window, and the alternative is the
defect this removes.

## Kelpi adaptation: the cursor follows surface focus (`0.4.0-kelpi.4`, 2026-08-25)

Upstream ghostty-web draws ONE cursor: a filled block, blinking, in every terminal on the page,
forever. That is fine for the single-terminal embedder it was written for and wrong for a
multiplexer — put four panes on screen and all four blink, so nothing on the canvas says which
one takes the keys. §N20 is the owner reporting exactly that.

Native ghostty draws two cursors and the difference is focus, not style. `src/renderer/cursor.zig`
is the whole rule, in priority order:

```zig
if (!state.cursor.visible) return null;      // DECTCEM still hides it
if (!opts.focused) return .block_hollow;     // ← before blink, before visual_style
if (state.cursor.blinking and !opts.blink_visible) return null;
return .fromTerminal(state.cursor.visual_style);
```

So an unfocused surface shows a hollow block **always** (steady, whatever the blink phase) and
**whatever style the terminal asked for** — a bar or underline cursor becomes an outline too.
`ghostty_surface_set_focus` is what feeds `opts.focused`, and on macOS it is driven by
`window.isKeyWindow && surface == focusedSurface && isFirstResponder`
(`BaseTerminalController.syncFocusToSurfaceTree`), which is why a backgrounded ghostty window has
no blinking cursor in it at all.

`-kelpi.4` ports that, in `lib/renderer.ts` plus three lines of `lib/terminal.ts`:

- **`CanvasRenderer.setFocused(focused)`** — the port of the C call. Two effects and no others:
  the treatment `renderCursor` picks, and the blink TIMER, which is stopped on focus loss and
  restarted *showing* on focus gain (`src/renderer/Thread.zig:379-424` does precisely this, so a
  pane that has just been clicked never opens on the dark half of someone else's phase).
- **`renderHollowCursor(x, y)`** — ghostty draws the hollow block as a sprite: fill the cell,
  punch out everything inset by `metrics.cursor_thickness`
  (`src/font/sprite/draw/special.zig:300-323`). That thickness is not measured from the font — it
  defaults to 1 and only `adjust-cursor-thickness` moves it (`src/font/Metrics.zig:32-34`) — and
  ghostty's metrics are DEVICE pixels. So this paints a one-device-pixel border under an identity
  transform rather than 1/dpr under the renderer's DPR-scaled one: a fractional cell origin would
  otherwise put the rectangle between device pixels and anti-alias the outline into a grey smear.
  The glyph underneath keeps its ordinary foreground, because ghostty's cursor-text inversion is
  applied to the filled block only (`renderer/generic.zig:2519`, `if (style == .block)`).
- **`cursorStateDirty`** — the cursor cell has to be repainted when the treatment changes and
  nothing else asks for it: no bytes arrived, the cursor did not move, and with `cursorBlink` off
  the per-frame "redraw the cursor line" branch is not taken either. Without it a pane that lost
  focus while idle kept its filled block painted until the next keystroke.
- **`Terminal.setFocused(focused)`** remembers the flag and passes it to the renderer it builds in
  `open()`, so an embedder that reports focus while the engine is still loading — every pane in a
  restored grid but one — does not come up blinking.

`RendererOptions.focused` defaults to `true`, so an embedder that never calls any of this gets
upstream's behaviour byte for byte.

Not addressed here: ghostty's `cursor-style-blink` and `adjust-cursor-thickness` config keys are
not parsed anywhere in this port, so the blink is whatever the embedder passes (`cursorBlink`,
`true` in Nex) and the outline is ghostty's default 1 px.

## Kelpi adaptation: the scrollbar strip is repainted (`0.4.0-kelpi.8`, 2026-08-31)

`CanvasRenderer.render()` now tracks whether the previous frame drew the scrollbar
(`scrollbarWasPainted`), and the first frame WITHOUT one forces the full row walk. One field,
one transition check, in `lib/renderer.ts` only.

**The defect — "text is cut off on the right side of the terminal".** `renderScrollbar` opens
with a backdrop: `paintDefaultBackground(scrollbarX - 2, 0, scrollbarWidth + 6, canvasHeight)` —
a ~14 px strip flush against the canvas's right edge, cleared to the default background on
**every frame the scrollbar is drawn** ("fixes ghosting when fading out", upstream's comment).
The canvas is exactly `cols × cellWidth` wide, so at a 13 px font (8 px advance) that strip sits
on top of the last **1.75 columns of text**.

While the scrollbar is visible that is the intended paint order — backdrop, then track, then
thumb, over the cells. The hole was the frame it stops:

- `render()` only calls `renderScrollbar` at `scrollbackProvider && scrollbarOpacity > 0`, so
  once the fade-out completes (`Terminal.fadeOutScrollbar` ends at opacity `0`) the scrollbar
  path is skipped entirely;
- the fade runs **after** the wheel has settled, so no row is dirty, `forceAll` is false and the
  viewport has not moved — the row walk paints **nothing**;
- so the strip keeps what the last fade frame left in it: cleared background with a ~2%-alpha
  thumb over it. The rightmost columns stay **erased** until the application happens to rewrite
  those rows. Every scroll gesture in every pane with scrollback left the terminal's right edge
  visually cut off — the full last column and most of the one before it.

The transition tracker closes it: `scrollbarPainted` is computed from exactly the condition the
draw uses, and `scrollbarWasPainted && !scrollbarPainted` promotes the frame to `forceAll`, which
repaints every row (the strip included) and costs one full walk per fade-out. It heals every
route into the state, not just the fade: the embedder's forced `repaint()` (theme change, late
font) used to pass the **default** `scrollbarOpacity = 1` and stamp a phantom full-opacity
scrollbar the render loop then never cleaned up — the loop's own frames pass the terminal's real
opacity (`0`), skip the path, and now force the restoring walk one frame later. (Nex's adapter
also stops asking for the phantom: `packages/client/src/terminal/renderer.ts` passes `0`
explicitly — but the engine no longer depends on embedders knowing that.)

Upstream behaviour is otherwise untouched: the backdrop still paints under a visible scrollbar
(the ghosting it exists for is real), and an embedder that never shows a scrollbar never takes
the forced walk — the field starts `false` and stays there.

## Verification of `0.4.0-kelpi.8` (2026-08-31)

- **Unit-level, in the app repo**: `packages/client/src/terminal/vendor-engine.test.ts` pins the
  bundle markers (`scrollbarWasPainted` read AND write inside `render()`) and the snapshot's
  three source lines; `packages/client/src/terminal/renderer.test.ts` pins the adapter half —
  `loadGhosttyEngine`'s `repaint()` hands the renderer `scrollbarOpacity 0` explicitly, against
  a mocked module.
- **Rebuild sanity**: `dist/ghostty-web.js` is **704.37 kB** as vite reports it (was 704.24 kB
  at `-kelpi.7`), built from `source/` with the documented recipe (`pnpm install` +
  `npx vite build`, wasm copied into dist); the build prints the four known `Bun` /
  `fs/promises` errors from `lib/ghostty.ts` and exits 0, as documented below.

## Kelpi adaptation: default cells follow a LIVE theme (`0.4.0-kelpi.7`, 2026-08-26)

The renderer can now be told which two colours the WASM terminal was **constructed** with —
`CanvasRenderer.setTerminalDefaultColors(bg, fg)` — and it resolves a cell carrying either of them
through the theme it is running **now** instead of painting the frozen components. It exists
because of **N18**, and because the state it works around is, again, below anything this fork can
patch.

**The defect.** `ghostty_terminal_new_with_config` takes `bg_color` / `fg_color` **once**, and no
export moves them afterwards. Measured directly against this wasm (`Ghostty.load()`, one terminal
configured `bg 0x0a0a0c` / `fg 0xffffff`, one write, `update()` + `getViewport()`):

- every cell — written or untouched — reports `bg 10,10,12` and `fg 255,255,255`, and
  `ghostty_render_state_get_bg_color` / `_fg_color` report the same pair;
- an `SGR 48;2;200;30;30` / `38;2;1;2;3` cell reports `200,30,30` / `1,2,3`, and the cell after
  `SGR 0` is back on the construction pair — so an explicit colour IS distinguishable from a
  default one, which is what makes the lookup below safe;
- **OSC 11 cannot move them**: this wasm answers `ESC ]11;rgb:30/19/34 ESC \` with
  `warning(osc): OSC 11 requires an allocator, but none was provided` → `invalid OSC command`, so
  the pair is fixed for the life of the terminal by construction, not merely by convention;
- a resize does not move them either, and a terminal built with **no** config reports
  `bg 0,0,0` / `fg 204,204,204` — upstream's own default, which is why the adaptation is inert
  for any embedder that does not opt in.

So after a live `theme = …` the embedder repaints everything it owns — the pane container, the
CSS tokens, the margins (`clear()`), the cursor (`theme.cursor`) — and then the render loop puts
the **old** background back over the cell area one row at a time, because `renderLine`'s
`paintDefaultBackground` lays down the new colour and pass 1 fills every cell on top of it in the
colour the cell reports. Measured end to end at both opacities (the audit's `settings-live-apply`
step, canvas histogram over 416 000 device pixels, sandbox daemon + real PTY + real Electron
window):

- **opacity 1**: `404 796` px of the old `10,10,12` against `10 360` of the new `48,25,52` on
  arrival (`404 803` after a screen-clearing write) — and the new colour is *only* the
  right/bottom margin, the part `clear()` paints and `renderLine` never touches. Glyphs stayed
  `255,255,255` (the previous theme's foreground) too;
- **`background-opacity = 0.85`**: `404 796` px of **opaque** `10,10,12` with only `10 360`
  cleared — i.e. a pane that was translucent goes **solid** in the previous theme's colour, which
  is the half §N17 made visible (its `clear()` no longer hides the stale fill behind an identical
  one).

**The patch**, one declaration and one lookup:

- `CanvasRenderer.setTerminalDefaultColors(background, foreground)` takes the same `0xRRGGBB`
  integers that were handed to `ghostty_terminal_new_with_config`, so the renderer's idea of
  "default" is the terminal's own, not a copy of the theme's.
- `Terminal.open()` calls it beside the `createTerminal` that consumed those numbers, and **only
  where the theme actually named the colour** — no config, or a theme naming neither, declares
  nothing.
- `isDefaultCellBackground` gains a clause for the construction background, at **every** opacity.
  Its two existing clauses stay: upstream's `(0,0,0)`, and `-kelpi.3`'s theme-background match
  under `allowTransparency`.
- `liveThemeColor(r,g,b)` returns `theme.background` / `theme.foreground` for a cell colour that
  is one of the two construction defaults and `null` otherwise; both `fillStyle` assignments —
  the cell background in pass 1 and the glyph in pass 2 — go through it before falling back to
  the cell's own components. Pass 1 needs it for `INVERSE` cells (whose background is the cell's
  *foreground*); pass 2 needs it for ordinary text.

**Why by value, and what it deliberately does not do.** The wasm flattens SGR to resolved RGB, so
"is this cell default" can only be asked by comparing components. The two default slots are safe
to ask that of: **before** a theme change the mapping is the identity in pixels (the terminal's
defaults *are* the theme's), so the whole of its effect lives inside the window N18 is about. The
16 palette entries are frozen in exactly the same way, and are deliberately **left alone**: an
indexed cell is indistinguishable from a true-colour cell that happens to match, so remapping
them would move colours an application asked for by name. The consequence is stated rather than
hidden — after a live theme change, text an application coloured with `SGR 31` keeps the previous
theme's red until the application repaints it, while default text and the background follow
immediately. Native Ghostty has no equivalent gap (it stores palette *indices* and
`ghostty_app_update_config` rebuilds the surface's whole frame); closing that last part needs a
wasm that can be told a new palette.

The honest edge is `-kelpi.3`'s, widened by exactly one case: a cell whose background an application
set **explicitly** to the terminal's default background now follows a theme change instead of
staying put. Before the change the two are the same colour, so nothing on screen can tell them
apart until the theme moves — at which point following it is the better of the two answers.

## Verification of `0.4.0-kelpi.7` (2026-08-26)

- **The defect and the fix, with one instrument, at both opacities.** The audit's
  `settings-live-apply` step (a sandbox daemon + shell — `mkdtemp`, `NEXD_*`, ephemeral ports —
  a fixture ghostty theme picked in the real Settings window, and a canvas histogram read off the
  engine's own canvas through CDP), run four times over the same 416 000 device pixels: the
  **pre-fix client bundle** (a `git archive HEAD` tree with its `-kelpi.6` engine rebuilt from
  source, served into this harness via `NEX_AUDIT_CLIENT_DIR`) fails at
  **404 796 px old / 10 360 px new** opaque and **404 796 px opaque old / 10 360 cleared** at
  `0.85`; the fixed tree comes back **414 883 px of `48,25,52` with 0 px of the old background**
  opaque, and **415 156 of 416 000 pixels CLEARED with 0 opaque pixels of the old background** at
  `0.85`. Glyphs move with it: `255,255,255` → `127,255,212`, the theme file's own `#7fffd4`.
- **In the shipped bytes.** The same two runs against
  `Nex.app/Contents/Resources/client` — the packaged app's own staged chunk, which carries
  `setTerminalDefaultColors` / `liveThemeColor` / `isTerminalDefaultBackground` /
  `isTerminalDefaultForeground` and **both** `fillStyle=this.liveThemeColor(` sites after
  minification — reproduce it: `415 156` px of `48,25,52` opaque, `415 156` cleared at `0.85`,
  0 px of the old background either way. `pnpm --filter @nex/shell smoke:packaged` is **61/61**
  against that build.
- **The assertion it goes green on is STRICTER than the one it was red on.** The audit used to
  accept the theme's background appearing anywhere in the canvas's top four colours — which the
  margin alone satisfied, and which is why this defect sat behind a passing assertion in every
  scoped run. It now requires the theme's background to be the **most-painted** colour with
  **zero** pixels of the previous one (or, under `allowTransparency`, a majority-cleared canvas
  with zero opaque pixels of the previous one), on arrival **and** after a full-screen redraw —
  the second of which used to be recorded-not-asserted precisely because this engine could not
  do it. Both fail on the pre-fix bundle and pass on this one.
- **The paint paths this bundle shares were re-measured, not assumed.** `-kelpi.7` edits the two
  methods `-kelpi.3` and `-kelpi.4` live in: §N20's `terminal-cursor-focus` comes back **4 / 37 / 0**
  with run-W's and run-X's numbers to the assertion (unfocused **88 lit of 480**, perimeter 88,
  one frame hash over 1 200 ms; focused `480 → 0 → 480 → 480 → 0`, two hashes), and §N17's
  `window-transparency` **2 / 11 / 0** in both directions (canvas alpha **0** in every sampled
  cell at `0.85`, opaque at 1, glyph alpha 255 either way). §N24's own probe is unmoved:
  `terminal-resize-storm` reports **2 384 frames, 280 held over 16 hold windows,
  `changedWhileHeld` 0, hold timeouts 0**, with §N23's nets green (0 U+FFFD, 0 missing, 0
  invented lines).
- **Rebuild sanity**: `dist/ghostty-web.js` is **704.24 kB** as vite reports it (was 700.12 kB at
  `-kelpi.6`, **+4.12 kB**), sha256
  `20c89a59f65e586e0e912f5854e9964d2cbf0ca132796fb25fe4e4302545bc4c`;
  `ghostty-web.umd.cjs` **646.74 kB**, sha256
  `714ab4bd0f55b3964954c58e97f08cf1cfa520c6e260ec491a54d08fb68531e6`; `index.d.ts` sha256
  `f5c01cb7c31fa7e56fab9410df471a25c41fc9d0f01444ca8c02593770b6cdda` (the new public method moved
  into it); `ghostty-vt.wasm` re-copied byte-identical (`d6f0326f…`);
  `__vite-browser-external-2447137e.js` unchanged
  (`f8c456031e5001c0cda4837cd9ee3a33d79beeba120ec633ec9d990632fb2aa6`). All of
  `-kelpi.2`/`-kelpi.3`/`-kelpi.4`/`-kelpi.5`/`-kelpi.6`'s markers are present in the new bundle, the
  `render()` paint-suspension guard is still its opening statement, and the chip label `-kelpi.2`
  removed is still absent (all asserted by `vendor-engine.test.ts`).
- **The toolchain was proven before it was trusted, again — twice.** The documented recipe was run
  against the *pristine* `-kelpi.6` source in a scratch sandbox and reproduced the shipping `-kelpi.6`
  artifacts **to the byte** (`ghostty-web.js` `60a3063011c01af3f32f80fac4086dc84ae622974ea5c5a6efd5b6127199b8d4`,
  `ghostty-web.umd.cjs` `4bdb132b…`, `index.d.ts` `1c5042e6…`), and again from a second,
  independently extracted `git archive HEAD` tree — same hash. The only delta in the `-kelpi.7`
  bundle is therefore the edits above.
- **`npx tsc --noEmit`** on the snapshot reports only the pre-existing `bun-types` entry-point
  error; nothing in `terminal.ts` or `renderer.ts`.

## Kelpi adaptation: a paint that can be suspended (`0.4.0-kelpi.6`, 2026-08-25)

The engine can now be told to stop producing frames — `Terminal.setPaintSuspended(boolean)` and
`CanvasRenderer.setPaintSuspended(boolean)` — and the canvas keeps the last frame it painted,
carried across any resize that happens meanwhile. It exists because of **N24**, and because the
state it protects against is below anything this fork can patch.

**The defect.** A widening `ghostty_terminal_resize` under heap churn — a sibling terminal freed
a moment earlier, which is what closing a pane does — leaves cells in libghostty-vt's own storage
that the VT never wrote. Read back they are runs of *monotonically increasing codepoints at a
constant stride*, i.e. non-text memory seen as text, plus the previous grid's rows spliced onto
the ends of the current ones. Measured in this tree:

- an engine-level probe (two terminals in one shared WASM instance; free the sibling, widen the
  survivor 60 → 150 columns) hits it on **119 of 120 cycles**, with the identical codepoints each
  time — `40684, 40804, 40924, 41044 …`, stride 120. **Verifier re-check (2026-08-25): this
  isolated figure did not reproduce** — three independently written constructions (fresh
  terminals per cycle, a long-lived survivor, both with render-loop cycles folded in) returned
  0/120 on an instrument proven against real cells, so the bare create/resize/free loop is NOT
  sufficient and the corruption appears to need the whole stack's heap conditions. The
  END-TO-END defect is unaffected: it reproduces at 10.8 flashes/100 cycles on the pre-fix tree
  with the constant-stride signature to the codepoint (`docs/audit/run-X-attempts/evidence/`),
  and the fix suspends painting across the entire window in which the cells can exist;
- the cells are **written by the wasm**, not read past its output: `ghostty_render_state_get_viewport`
  returns `count === totalCells` on every one of those calls (so this is *not* the `getViewport()`
  landmine `-kelpi.5` documents below — that one is real and still unreached), and zeroing the
  destination buffer before the call changes nothing;
- `ghostty_render_state_update()` reports the rows dirty and `needsFullRedraw()` is `true`, so the
  render state is doing what it is told; the garbage survives `markClean()` + a second `update()`,
  and survives resizing back to the old grid. It is in the terminal's storage, not in the render
  state's copy of it;
- **only a full rewrite clears it.** RIS (`ESC c`) does; an innocuous `ESC[0m` does not; twenty
  further idle frames all still carry it.

`ghostty-vt.wasm` here is byte-identical to npm `ghostty-web@0.4.0` and there is no Zig toolchain
in this environment, so the state cannot be fixed at its source. What can be guaranteed is that
**no frame is ever produced from it**, and that needs a hook in the JS half, because the paint is
the engine's: `startRenderLoop()` renders every rAF, and `Terminal.resize()` forces a full render
of its own the moment the grid moves.

**The patch**, three edits and one guard:

- `CanvasRenderer.render()` returns on `this.paintSuspended` as its **first statement**, before
  the buffer is read — so a suspended terminal never converts a single cell into a pixel. Dirty
  flags are left alone (`clearDirty()` is skipped with everything else), which is why the resume
  forces a full frame rather than an incremental one.
- `CanvasRenderer.resize()` copies the canvas to an offscreen bitmap and lays it back down after
  the new dimensions are applied, *when suspended*. Setting `canvas.width` wipes the surface, so
  without this the freeze would be a blank pane rather than the last good frame. The default
  background is still painted first, so the newly exposed area is background in the opaque case
  and cleared in the `allowTransparency` case (`-kelpi.3`'s paint, unchanged).
- `Terminal.resize()` skips its own `canvas.width`/`height` re-assignment while suspended. That
  block re-sizes the canvas in CSS pixels and drops the device-pixel-ratio scaling
  `renderer.resize()` just applied; unsuspended it is harmless because the forced render notices
  the mismatch and re-sizes properly, but with the render suppressed there is nothing to notice
  it and a retina canvas would sit at half resolution for the whole suspension.
- `Terminal.setPaintSuspended()` remembers the flag across `open()` (same shape as `-kelpi.4`'s
  `setFocused`) and forces one full render on resume.

`paintSuspended` starts `false` and nothing inside the engine sets it, so an embedder that never
calls this gets upstream's behaviour exactly.

**What the embedder does with it** (`packages/client/src/terminal/renderer.ts`): suspend before
the grid changes, resume when the authoritative server-side replay has been written back in. The
daemon owns the pane's contents — it resizes the PTY and its own VT, waits 150 ms for the gesture
to settle, snapshots and replays (N11/N12) — so the window between the client's resize and that
replay is precisely the window in which the engine holds a grid nobody has told it the contents
of. Suspending across it makes the two look like one step to the canvas. There is a timeout on
the hold, because a pane must never be frozen by a replay that does not arrive.

## Verification of `0.4.0-kelpi.6` (2026-08-25)

- **The defect, at frame level, end to end.** `scripts/ui-audit/resize-flash-storm.mjs`: a sandbox
  daemon (`mkdtemp`, `NEXD_*`, ephemeral non-reserved ports), a real PTY running a real zsh, the
  real client `ingest.ts` and the real client renderer adapter, and a ~60 Hz ticker that reads the
  cells the engine would paint and classifies each frame. Driving the owner's gesture — a
  LEFT/RIGHT split, multibyte output in both panes, close the sibling, adjust, repeat — over 120
  cycles: **13 flashes, 121 garbage frames, longest run 10 frames, median 9** (the daemon's whole
  settle window) with the hold disabled, and **0 garbage frames, 0 hold timeouts** with it on.
  The captured bad frame carries the signature exactly: 88 consecutive foreign codepoints at a
  constant stride of 124, starting at `48386`, with the rows below carrying other rows' text.
- **The guard is first.** `vendor-engine.test.ts` pins `setPaintSuspended` / `isPaintSuspended` /
  `this.paintSuspended` in the built bundle *and* asserts, by pattern, that `render()`'s early
  return is its opening statement — a suspension that fires after the first cell read is not a
  suspension.
- **Rebuild sanity**: `dist/ghostty-web.js` is **700.12 kB** as vite reports it (was 696.60 kB at
  `-kelpi.5`, +3.52 kB), sha256
  `60a3063011c01af3f32f80fac4086dc84ae622974ea5c5a6efd5b6127199b8d4`;
  `ghostty-web.umd.cjs` **645.71 kB**, sha256
  `4bdb132bcb709093c5e90512ed5cdfafe2c673006e9543e4edbea7ac80ddcf76`; `index.d.ts` sha256
  `1c5042e611b251eb241081292e9a998cf63e7073687493b77834344357f9f22f` (the two new public methods
  moved into it); `ghostty-vt.wasm` re-copied byte-identical (`d6f0326f…`);
  `__vite-browser-external-2447137e.js` unchanged
  (`f8c456031e5001c0cda4837cd9ee3a33d79beeba120ec633ec9d990632fb2aa6`). All of
  `-kelpi.2`/`-kelpi.3`/`-kelpi.4`/`-kelpi.5`'s markers are present in the new bundle and the chip label
  `-kelpi.2` removed is still absent (asserted by `vendor-engine.test.ts`).
- **The toolchain was proven before it was trusted, again.** The documented recipe was run first
  against the *pristine* `-kelpi.5` source in a scratch sandbox and reproduced the shipping
  `-kelpi.5` artifacts **to the byte** (`ghostty-web.js` `9899a94f…`, `ghostty-web.umd.cjs`
  `1725c3fd…`). The only delta in the `-kelpi.6` bundle is therefore the edits above.
- **`npx tsc --noEmit`** on the snapshot reports only the pre-existing `bun-types` entry-point
  error; nothing in `terminal.ts` or `renderer.ts`.
- **The paint paths `-kelpi.6` shares a bundle with were not assumed.** `render()`'s early return
  sits above §N17's `paintDefaultBackground` and §N20's `renderHollowCursor`, and neither is
  reachable while suspended by construction; both are re-measured in the run this change ships
  with (`packages/client` transparency + cursor-focus suites, and the audit's scoped
  transparency / cursor-focus recipes).

## Kelpi adaptation: `write()` survives zero bytes (`0.4.0-kelpi.5`, 2026-08-25)

One line, and it closes the oldest open defect in the register (**N1**, and the `external-editor`
`RangeError` `run-U` and `run-V` both logged).

`GhosttyTerminal.write()` (`lib/ghostty.ts`) does, unconditionally:

```ts
const ptr = this.exports.ghostty_wasm_alloc_u8_array(bytes.length);
new Uint8Array(this.memory.buffer).set(bytes, ptr);
```

For `bytes.length === 0` the allocator returns Zig's **non-null sentinel for a zero-size
allocation** — `0xFFFFFFFF`, which JS reads back off the `i32` export as **`-1`** — and
`Uint8Array.prototype.set(empty, -1)` rejects the offset: `RangeError: offset is out of bounds`.
Measured directly against this wasm (`ghostty_wasm_alloc_u8_array(0) → -1`, every non-zero size
returning a pointer that fits); it is not a heap-corruption symptom and it is not intermittent —
**every** zero-length write throws, on every terminal, always.

Nex feeds it zero bytes routinely. The daemon replays the pane's server-side VT snapshot on
attach, and a pane whose shell has not printed yet serializes to the empty string, so the frame is
zero-length and the FIRST write into the fresh engine is the one that throws — which is exactly
N1's "a newly created pane sometimes came up with *terminal renderer failed to start*", exactly
why it clustered on panes created six-at-a-time, and exactly why a retry usually cleared it (by
the second attempt the prompt had arrived and the snapshot was no longer empty). In a 60-round
close/adjust storm against a sandbox daemon, **61 of 181 replay frames were empty**; with the
engine unpatched every one of them poisoned an engine (478 faults, 478 rebuilds), and with the
guard in place: **0 faults**.

```ts
if (bytes.length === 0) return;
```

A no-op write is a no-op — nothing downstream can tell the difference, and upstream's behaviour
for every non-empty write is byte-identical. Nex also guards the caller
(`packages/client/src/terminal/renderer.ts`), because that layer is what decides whether a pane
restarts and it must never restart over zero bytes; both are deliberate, and either one alone
fixes the symptom.

Not addressed here (a landmine found while reading, not reached by any caller in this fork):
`getViewport()` asks the render state for `_cols * _rows` cells and then parses that many out of
the buffer regardless of the `count` the WASM call returns, so a JS/WASM grid disagreement would
have it parse *uninitialised heap* into the cell pool — garbage codepoints, straight to the
canvas. Every caller today goes through `getLine()`, which calls `update()` first and makes
`count` the full grid; measured across alt-screen switches, DECCOLM and `CSI 8 t` the two never
disagree. Left alone rather than widened into an unmeasured patch. **Re-measured for `-kelpi.6`
(2026-08-25) and still unreached**: across the widening-resize storm that reproduces N24 on
demand, `ghostty_render_state_get_viewport` returned `count === totalCells` on every call, and
zeroing the destination buffer before the call left the garbage untouched — so N24 is the wasm
writing those cells, not this function reading past them. The landmine remains real and remains
unfired.

## Verification of `0.4.0-kelpi.5` (2026-08-25)

- **The fault, reproduced and then absent, against a real daemon.** Headless client speaking the
  real pane-stream protocol to a sandbox daemon (`mkdtemp`, `NEXD_*`, ephemeral non-reserved
  ports), feeding every frame through the client's own `ingest.ts` into this engine: 60 rounds of
  split → resize → close → resize. Before: 478 `RangeError: offset is out of bounds`, every one
  of them on an empty replay frame. After: **0**, same script, same seed of work.
- **The allocator, directly.** `ghostty_wasm_alloc_u8_array(0)` returns `-1`; `1 KiB`, `64 KiB`,
  `1 MiB` and `4 MiB` all return pointers that fit inside `memory.buffer` after the growth the
  call itself performs. So the guard is the whole fix, and no pointer arithmetic changed.
- **Partial UTF-8 is NOT this bug and needs no patch**: splitting a mixed box-drawing/CJK/emoji
  chunk at every one of its 75 byte boundaries and writing the two halves produces the identical
  screen 75/75 times — the WASM stream parser holds its decoder state across `write()` calls, as
  a streaming decoder must.
- **Rebuild sanity**: `dist/ghostty-web.js` is **696.60 kB** as vite reports it (was 696.56 kB at
  `-kelpi.4`, +0.04 kB), sha256
  `9899a94fb6279ee2b2b9ae220f2b69ba3b9ca70ca56d2216ab90b2d6ad2ab4aa`;
  `ghostty-web.umd.cjs` sha256
  `1725c3fd97434da09967047d332604562a5b27b456f656e3cf3518108d3eceec`; `index.d.ts` **unchanged**
  from `-kelpi.4` (`2d4f75a1…`, no public type moved); `ghostty-vt.wasm` re-copied byte-identical
  (`d6f0326f…`). All of `-kelpi.2`/`-kelpi.3`/`-kelpi.4`'s markers are present in the new bundle and the
  chip label `-kelpi.2` removed is still absent (asserted by `vendor-engine.test.ts`).
- **The toolchain was proven before it was trusted**: the same scratch-sandbox recipe, run against
  the *pristine* `-kelpi.4` source (`git show HEAD:…/lib/ghostty.ts`), reproduces the shipping
  `-kelpi.4` artifacts to the byte (`d96985f7…`, `03ab14cb…`, `2d4f75a1…`). The only delta in the
  `-kelpi.5` bundle is therefore the four lines above.

## Verification of `0.4.0-kelpi.4` (2026-08-25)

Sandboxed throughout, same discipline as below (`mkdtemp` root, `NEXD_*` overrides, ephemeral
non-reserved ports, private Electron `--user-data-dir`).

- **Device-pixel readback of the cursor cell, live, two panes** — audit step
  `terminal-cursor-focus` (new), local artifact `docs/audit/n20-cursor-focus/`.
  The cursor is parked on a known cell by a CUP escape and held there by `cat`, then the cell is
  sampled five times 300 ms apart (1200 ms — longer than two 530 ms blink periods), counting the
  pixels that are NOT the background colour read from the next cell along. On a 20 × 24 device-px
  cell:
  - **unfocused: `88` lit, which is exactly the perimeter** (2·20 + 2·24 − 4), *identical in all
    five frames* (one distinct frame hash), all four edge probes lit `[255,255,255,255]` and the
    centre on the background `[10,10,12,255]`; the pixel one in from the corner is background, so
    the border is the single device pixel ghostty draws at dpr 2;
  - **focused: `480` of `480`** at its brightest — the whole cell — and `0` in another frame
    (`lit 0 → 480 → 480 → 0 → 0`, two distinct frame hashes): filled, and blinking;
  - both treatments are painted in the SAME colour (focused fill `[255,255,255,255]` = unfocused
    outline), i.e. one theme, two treatments.
- **The window's half, same readback**: a `blur` on the window takes the focused pane to
  `88 → 88 → 88 → 88 → 88`, one distinct frame — hollow and steady — and a `focus` restores
  `480 → 0 → 480 → 480 → 0`. Dispatched rather than acted out, because taking the OS focus away
  from the harness takes it away from the debugger driving it; the listener, the state and the
  paint are the ones a real ⌘Tab reaches, and the step says so under `needs-eyes`.
- **On the PACKAGED app's own client bytes**, which is what the owner runs: `pnpm --filter
  @nex/shell package`, then the same step against
  `Nex.app/Contents/Resources/client` (`NEX_AUDIT_CLIENT_DIR`, added to the harness for this) —
  **21 assertions, 0 failed, 0 step errors, 0 renderer console errors**, the same 88/480 numbers.
  The staged tree is byte-identical to `packages/client/dist` (`diff -rq` clean;
  `ghostty-web-Bfp8I_An.js` sha256 `0fdaaaf1…`). What could NOT be done here: driving the packaged
  BINARY over CDP. `Nex.app`'s DevTools port accepts a TCP connection and then never answers
  `/json` — reproduced standalone with no daemon involved (`curl` times out, `lsof` shows the
  listener), so `audit.mjs --packaged` cannot attach at all. That is older than this change and
  independent of it (this patch touches only the client bundle), and it is worth a ledger row of
  its own.
- **Terminal fidelity, unchanged**: `fresh-boot, terminal-glyphs, terminal-size-matrix,
  terminal-input-matrix, split-keybinding, terminal-ime, terminal-cursor-focus` in one run —
  **98 assertions, 0 failed, 0 step errors**
  (local artifact `docs/audit/n20-cursor-focus-fidelity/`). The IME
  step matters most here: it measures the textarea and preedit against the cursor CELL, and it
  still reports **off by 0×0 px** at both probes.
- `pnpm --filter @nex/shell smoke:terminal` — **19/19**, including the `tall` / `re-attach` /
  `re-boot` phases that were red under the concurrent window work at `-kelpi.3`.
- Client unit suite via `vitest run packages/client` — **149 files, 2195 tests**, all passing,
  including `vendor-engine.test.ts` (extended with the `-kelpi.4` markers and the version bump) and
  the new `TerminalPane` / adapter cases.
- Rebuild sanity: `dist/ghostty-web.js` is **696.56 kB** as vite reports it (was 691.93 kB at
  `-kelpi.3`, +4.63 kB), sha256 `d96985f76e37733c9625ddce3215a9caf02fe185fc86a9512e407dae55d64f34`;
  `ghostty-web.umd.cjs` sha256 `03ab14cb18d425b231deba7d750d4870382d85116f5fef250a39df7c4c77676d`;
  `index.d.ts` sha256 `2d4f75a1c2ca701e873c5139c107817b9ecf5861fa8d665fd28b6d7929f99b2c` (it
  exports `setFocused` on both the Terminal and the renderer);
  `__vite-browser-external-2447137e.js` byte-identical to `-kelpi.3`
  (`f8c456031e5001c0cda4837cd9ee3a33d79beeba120ec633ec9d990632fb2aa6`); `ghostty-vt.wasm`
  re-copied byte-identical (`sha256 d6f0326f1874ad2ce9f289e3a4a0c5f3507d4cb38d8747e4b287def470a0c60a`).
  The bundle still contains `data-ime-preedit` / `data-ime-caret` / `syncImeCaret` /
  `paintDefaultBackground` and no `조합중`, and now also `setFocused`, `renderHollowCursor` and
  `cursorStateDirty`.
- `npx tsc --noEmit` on the snapshot reports only the pre-existing `bun-types` complaint; `vite
  build` prints the four known `Bun` / `fs/promises` errors from `lib/ghostty.ts` and exits 0, as
  documented below.
- What is still NOT verified, and cannot be from here: that a real ⌘Tab away from the app (rather
  than a dispatched `blur`) stops the cursor blinking. Chromium's delivery of the window event is
  the one link a page cannot observe about itself.

### Re-verified independently (the N19/N20 verifier, 2026-08-25)

- **The rebuild recipe above was run as written, in a scratch sandbox, and it reproduces `dist/`
  BYTE-IDENTICALLY.** `cp -R source /tmp/…` → the repo's own `ghostty-vt.wasm` at the root →
  `pnpm install` → `npx vite build` → `cp ghostty-vt.wasm dist/`. All five artifacts match the
  hashes documented above to the byte (`ghostty-web.js` `d96985f7…`, `ghostty-web.umd.cjs`
  `03ab14cb…`, `index.d.ts` `2d4f75a1…`, `__vite-browser-external-2447137e.js` `f8c45603…`,
  `ghostty-vt.wasm` `d6f0326f…`), vite reports **696.56 kB** as documented, and the build prints
  exactly the four `Bun` / `fs/promises` errors and exits 0. The installed
  `packages/client/node_modules/ghostty-web` is `0.4.0-kelpi.4` with the same `dist` hash.
- **The Zig this section quotes was read, not taken on trust**: `src/renderer/cursor.zig` in the
  Swift checkout returns `.block_hollow` immediately after the `!state.cursor.visible` check and
  before both the blink check and `.fromTerminal(state.cursor.visual_style)`, exactly as
  transcribed.
- **Live, twice more**: `run-V` (local artifact `docs/audit/run-V/index.md`) step 70 — the same 88-of-88
  perimeter unfocused and 480-of-480 focused, one frame hash against two, window blur `88 × 5` and
  window focus `480 → 0 → 480 → 480 → 0` — and, because that step runs after the appearance steps
  drag the client to `background-opacity 0.85`, its background probe reads `[0,0,0,0]`: §N17's
  cleared canvas and §N20's cursor **compose**. Re-measured on the packaged app's own staged
  renderer bytes in `run-V-packaged-client` (local artifact `docs/audit/run-V-packaged-client/index.md`)
  (9 steps / 66 assertions / 0 failed), and the transparency pair re-run in both directions with
  the cursor in place (`run-V-attempts/scoped-transparency-{opaque,transparent}window`, 11
  assertions each, 0 failed).
- Gates around it: `pnpm typecheck` clean, shell suite 578 / 578, and all five live smokes green on
  a freshly packaged bundle (39 / 71 / 46 / **19 terminal fidelity** / 61).

## Verification of `0.4.0-kelpi.3` (2026-08-25)

Sandboxed throughout (`scripts/ui-audit/lib/stack.mjs`: `mkdtemp` root, `NEXD_*` overrides,
ephemeral non-reserved ports, private Electron `--user-data-dir`), never the dev stack.

- **Canvas readback, live pane, `background-opacity = 0.85`** — `getImageData` on the engine's
  own canvas at four rows down the pane plus three margin pixels: **`(0, 0, 0, 0)` at all
  seven**, on the boot pane *and* on a pane created afterwards by `nex pane split`. Before the
  patch the same seven read `(10, 10, 12, 255)`.
- **On the PACKAGED app too**, which is where the defect was reported: the same readback against
  `packages/shell/out/Nex-darwin-arm64/Nex.app`'s own binary and its own staged client — window
  logged `transparent (background-opacity 0.85)`, `data-terminal-transparent="true"`, all seven
  points `(0, 0, 0, 0)` on both panes, glyph alpha 255, and the app root / `<body>` / grid all
  `rgba(0, 0, 0, 0)` with the pane's `rgba(10, 10, 12, 0.85)` the only painted layer.
- **Glyphs stayed opaque** in the same frame: the prompt row scanned 900 × 24 device px, **max
  alpha 255**, 934 lit pixels (i.e. the text and only the text).
- **The opaque default is unchanged**: with no `background-opacity` line the window logs
  `opaque (background-opacity 1.00)`, the pane reports `data-terminal-transparent="false"`, and
  the same seven pixels read `(10, 10, 12, 255)` with the prompt-row scan fully lit
  (21600/21600) — the fill path, untouched.
- `pnpm --filter @nex/shell smoke:terminal` — **14/19**, and the five that fail are *not* this
  patch's. They are the `tall`, `re-attach` and `re-boot` phases, every one of them a claim
  about the WINDOW's restored bounds and the daemon's geometry cache (`prompt widths [122,122]`
  against `COLUMNS=84` — the wide session's grid surviving into the tall one). The `wide` and
  `narrow` phases, which exercise exactly the chain this patch touches — the Nerd font, the
  canvas fitting the pane, `$COLUMNS`, a `$COLUMNS`-wide ruler and a p10k-shaped prompt filling
  it exactly — are **green**. The smoke rebuilds the shell bundle before it runs, and
  `packages/shell/src/main.ts` is being rewritten concurrently in this working tree by the N14 /
  N15 / N16 lanes (`showWindow`, `presentWindow`, a new `ready-to-show` focus handoff); nothing
  in this change can move a window or a column count. Re-run once those land to attribute it
  properly.
- Client unit suite via `vitest run packages/client` — **148 files, 2170 tests**, all passing,
  including this directory's `vendor-engine.test.ts` (extended with the `-kelpi.3` markers).
- Rebuild sanity: `dist/ghostty-web.js` is **691.93 kB** (was 689.55 kB at `-kelpi.2`'s recipe
  numbers), still contains `data-ime-preedit` / `data-ime-caret` / `syncImeCaret` and no
  `조합중`, and now also `paintDefaultBackground`. `ghostty-vt.wasm` re-copied byte-identical
  (`sha256 d6f0326f1874ad2ce9f289e3a4a0c5f3507d4cb38d8747e4b287def470a0c60a`).
- What is still NOT verified here, and cannot be: that the desktop is actually visible through
  the pane. A CDP screenshot composites the PAGE, not the screen behind the window. Every layer
  between the two is asserted (window flag, computed styles, canvas alpha); the last inch is a
  human looking at a real screen.

## Verification at integration time (2026-08-21)

- Root `pnpm check` green; terminal-fidelity smoke 19/19; audit steps fresh-boot,
  terminal-glyphs, terminal-size-matrix, terminal-input-matrix, split-keybinding: 55
  assertions, 0 failed (byte-identical ctrl+key codes, DECCKM arrows, SGR mouse reports).
- IME end to end: real `CompositionEvent`s on the engine textarea in a live pane delivered
  한글 to the PTY exactly once (one 6-byte UTF-8 input frame observed on the wire; rendered
  glyphs verified by screenshot under `cat`).

## Verification of `0.4.0-kelpi.2` (2026-08-21)

- `pnpm --filter @nex/shell smoke:terminal` — **19/19**, unchanged (the caret sync runs on every
  frame in every one of those panes; the geometry, ruler and re-attach checks are the regression
  net for it).
- `pnpm --filter @nex/client` unit suite via `vitest run packages/client` — 95 files, **1355
  tests**, all passing.
- Audit `--only fresh-boot,terminal-input-matrix,terminal-ime --no-build` → `docs/audit/terminal-ime-caret/`
  — **54 assertions, 0 failed, 0 step errors**, of which `terminal-ime` is 29: the 21 that
  guarded `-kelpi.1` plus 8 new positional ones. The numbers that matter, all from that run's
  `index.md`:
  - textarea at rest, cursor parked by `printf '\033[3;10H'`: measured `{x:294,y:86,w:8,h:15}`
    against a computed cell origin of `{x:294,y:86}` — **off by 0×0 px**, and a whole cell in
    size rather than the old 1×1;
  - preedit while composing at the same cell: **off by 0×0 px**, `2px solid` underline, one cell
    tall, carrying 한 and nothing else;
  - a second cell (`CUP(7,24)`): both elements again **0×0 px** off, and 14 cells right / 4 rows
    down from the first probe, so the anchor moved with the cursor rather than sitting at a
    fixed offset from the container;
  - after `compositionend`: preedit `display:none` with its text removed, and the textarea at
    `454` where it composed at `406` — **6 cells**, exactly the width the committed 테스트 takes
    on screen.
- Screenshots read, not just captured: `03-terminal-ime-preedit-at-caret.png`,
  `03-terminal-ime-preedit-tracked.png`, `03-terminal-ime-composing.png` (한 underlined at the
  caret under `sh-3.2$ cat`), `03-terminal-ime-composed.png` (`한글 Q`, no preedit left behind).
- What is still NOT verified, here or anywhere in CI: that macOS then opens the candidate window
  at that box. The rect is what the browser reports; the drawing is the input method's, in a
  surface CDP cannot see. TERM-033 stays partial for that reason.

## `source/` — the patched TypeScript, and how to rebuild from it

`dist/` is the artifact the app loads, and since #6 it **is** in git: the root `.gitignore`
ignores every other `dist/` in the tree and un-ignores this one, so a fresh clone installs a
working engine and needs no rebuild. `source/` is what lets the artifact be regenerated rather
than trusted: it is the exact patched tree the shipping `dist/` was built from
(`lib/` including `lib/addons` and `lib/providers` and the upstream unit tests, plus
`package.json`, `vite.config.js`, `tsconfig.json`, `biome.json`, `.prettierrc`). No
`node_modules`, no `.git`, no `dist` — those are reproduced, not carried.

One thing that looks wrong and is not: `source/package.json` says `"version": "0.3.0"`, because
that is what upstream's own `v0.4.0` tag says. The `-kelpi` version lives in this directory's
`package.json` (the one the workspace override installs), not in the snapshot.

### Rebuild the JavaScript bundle

A clone does not need this. Run it only after changing `source/` or `ghostty-vt.wasm`, and
commit the regenerated `dist/` with that change. The bundle is a tracked artifact, and a
source edit that does not reach it changes nothing in the app.

Run from the Kelpi checkout root with Node 24 or newer and pnpm:

```sh
pnpm vendor:build
```

`scripts/build-vendor-engine.mjs` is that command, and its header carries the reasoning for
each step. It builds from the tracked TypeScript and tracked patched WASM; it does not need
Bun, Zig or a separate upstream clone. In order it: copies `source/` into a fresh scratch
directory outside the checkout; stages `ghostty-vt.wasm` at that directory's root, which is
what `lib/ghostty.ts`'s `new URL('../ghostty-vt.wasm', import.meta.url)` resolves against and
therefore what makes vite inline the engine instead of leaving a runtime fetch behind; runs
`pnpm install --ignore-workspace` and `pnpm exec vite build` there, because the snapshot has no
lockfile and its build dependencies must resolve independently of Kelpi's frozen workspace
lockfile; copies the WASM into the built `dist/`; **refuses to publish** unless both bundles
inline exactly the tracked WASM; replaces `vendor/ghostty-web-patched/dist`; then runs
`pnpm install --frozen-lockfile` and re-checks the installed copy, since pnpm materialises the
`file:` override as a copy and a new bundle is invisible to typecheck and tests until it does.

`--keep` retains the scratch directory for inspection; `--no-install` stops before the
workspace reinstall, which leaves the tree importing the previous bundle.

Run the [embedded-WASM check](#a-new-wasm-is-not-shipped-until-the-dist-is-rebuilt-on-top-of-it)
above after installation. It fails if either vendor bundle or the installed client
copy is missing or contains a different engine. If a prior install retained stale generated
files, run `pnpm install --frozen-lockfile --force` and repeat the check. Do not copy an older
worktree's bundle to make the check pass.

After verification, `pnpm --filter @kelpi/client build` builds the web client, or follow the
[private-instance guide](../../docs/plugin-development.md#start-a-private-instance) to build and
launch the whole application beside an installed Kelpi. The launcher builds app packages;
it does not rebuild this vendor bundle.

The WASM is the one thing `source/` does not carry (423,289 bytes for `-kelpi.13`);
`vendor/ghostty-web-patched/ghostty-vt.wasm` **is** in git, which is where the staged copy comes
from and NOT npm: `sha256 7de61fbc80d6e2a2ea74c241e22f41eca77ca2fd5a7885acd1e2789b4e49233f`.
Since `-kelpi.13` it is no longer the npm package's binary. npm's is
`d6f0326f1874ad2ce9f289e3a4a0c5f3507d4cb38d8747e4b287def470a0c60a` and taking it would reopen
#165. To rebuild the wasm itself rather than copy it, see "`ghostty-vt.wasm`: the Zig half".

Sanity checks on a rebuild: the recorded `-kelpi.13` outputs are 709.40 kB for
`dist/ghostty-web.js` and 649.19 kB for `dist/ghostty-web.umd.cjs`. Resolved build-tool versions
may change formatting or size; the embedded-WASM hash and vendor guards are the correctness
checks. The tracked bundle was reproduced byte-for-byte by `pnpm vendor:build` under Node
24.15.0 / pnpm 10.28.1, which resolved vite 4.5.14 (`ghostty-web.js`, `ghostty-web.umd.cjs`,
`index.d.ts` and `__vite-browser-external-2447137e.js` all identical), so a rebuild that changes
those files has changed the inputs or the toolchain and the diff deserves reading. The ESM bundle contains `data-ime-preedit`, `data-ime-caret`, `syncImeCaret`,
`paintDefaultBackground` (`-kelpi.3`), `setFocused` / `renderHollowCursor` / `cursorStateDirty`
(`-kelpi.4`), `if (B.length === 0)` in `write()` (`-kelpi.5` — the minifier keeps the guard as its
own statement), `setPaintSuspended` / `isPaintSuspended` / `this.paintSuspended` with the
early return as `render()`'s opening statement (`-kelpi.6`), `setTerminalDefaultColors` /
`liveThemeColor` / `isTerminalDefaultBackground` / `isTerminalDefaultForeground` with **two**
`fillStyle = this.liveThemeColor(…) ?? this.rgbToCSS(…)` sites (`-kelpi.7` — one per pass),
`this.scrollbarWasPainted` read (`&&`) and written (`=`) inside `render()` (`-kelpi.8` — the
scrollbar-strip restore), and no `조합중` (the chip label `-kelpi.2` removed). Those markers are asserted in CI by
`packages/client/src/terminal/vendor-engine.test.ts`, which also pins the version this file
documents — bump both together or the guard fails. `npx tsc --noEmit` on the snapshot reports only
the pre-existing `bun-types` / `fs/promises` errors in `lib/ghostty.ts` (the tsconfig asks for
`bun-types`, which the npm install does not provide); nothing in `terminal.ts`, `renderer.ts` or
`input-handler.ts`.

The recorded `vite build` printed those same four pre-existing declaration errors and still
exited 0. Record diagnostics from a new rebuild separately; an exit code or bundle size alone
does not verify the engine. Run the embedded-WASM check and the repository vendor tests.

## Refreshing

When upstream ships 0.5.0 (release PR #182 pending): check whether #120/#159 merged, drop this
vendor dir and `overrides['ghostty-web']` in `pnpm-workspace.yaml`, take the npm release, and re-run the
terminal smoke + audit input matrix + the IME audit step before trusting it.

Note that **none** of the six Kelpi adaptations is an upstream PR. Taking a future npm release
wholesale would:

- put the preedit back in the container's corner and reopen TERM-032 / TERM-033 — so re-apply
  the `syncImeCaret` / `setPreedit` / `updatePreedit` trio and the textarea styling in `open()`,
  or carry them as this vendor dir does;
- make `allowTransparency` inert again, which turns every `background-opacity < 1` terminal
  solid and reopens **N17** — so re-apply `paintDefaultBackground`, `isDefaultCellBackground`
  and the option's journey from `this.options` into the `CanvasRenderer`; and
- take `setFocused` away, at which point every pane on screen blinks a filled block again and
  **N20** is back — so re-apply `setFocused` on both the Terminal and the renderer,
  `renderHollowCursor`, the `cursorStateDirty` repaint and the `!this.focused` clause in the
  render loop's cursor-visibility test. The client half (`TerminalRenderer.setSurfaceFocus`,
  `EngineHandle.setSurfaceFocus`, the pane's `focused && visible && windowFocused`) lives in this
  repo and survives; it would simply be talking to an engine that ignores it; and
- put the zero-length `write()` throw back, reopening **N1** — a pane whose replay frame is empty
  (its shell has not printed yet) would again poison its engine on the first write and, three
  attempts running, paint the *terminal renderer failed to start* placeholder. Re-apply the
  `if (bytes.length === 0) return;` guard in `GhosttyTerminal.write`. Unlike the other three this
  one is also defended in the client (`renderer.ts` skips zero-length writes), so taking a
  regressed engine would not be visible — which is precisely why the marker below is asserted; and
- take `setPaintSuspended` away, reopening **N24** — the app would go on calling it, the call
  would land on nothing, and the resize→replay hold would silently stop holding: rows of
  constant-stride garbage codepoints flashing for the length of every settled-resize window,
  strongest when a pane in a left/right split is closed. Re-apply the early return at the top of
  `CanvasRenderer.render()`, the frozen-frame copy in `CanvasRenderer.resize()`, the suspended
  branch in `Terminal.resize()`'s canvas re-assignment and `Terminal.setPaintSuspended`. This is
  the one adaptation whose absence is invisible to every unit test in the client, because the
  client half keeps working perfectly — which is what the `render()`-guard pattern assertion in
  `vendor-engine.test.ts` and the per-frame canvas probe in `terminal-resize-storm` are for; and
- take `setTerminalDefaultColors` away, reopening **N18** — `Terminal.open()` would declare
  nothing, every default cell would go back to being painted in the colour the WASM terminal was
  BORN with, and a live `theme = …` would repaint the CSS, the margins and the cursor while the
  cell area kept the previous theme (opaquely, so a `background-opacity < 1` pane goes solid until
  relaunch). Re-apply `setTerminalDefaultColors` on the renderer, the `isTerminalDefaultBackground`
  clause in `isDefaultCellBackground`, `liveThemeColor` at both `fillStyle` sites, and the
  declaration in `Terminal.open()` beside `createTerminal`. Like `-kelpi.6` this one is invisible to
  a unit test that only runs the client — the call simply lands on nothing — which is why
  `vendor-engine.test.ts` counts the paint sites in the built bundle and the audit's
  `settings-live-apply` step asserts the theme's background is the canvas's *dominant* colour
  rather than merely present on it; and
- take the upstream `ghostty-vt.wasm` wholesale, reopening **#165**, and this is the one a
  wholesale refresh is MOST likely to lose, because every other adaptation lives in TypeScript
  that a merge would conflict over, while the wasm is a binary that gets overwritten without a
  word. A pane that has been narrow and is widened again would go back to gluing the rows a TUI
  repainted while it was narrow into fixed-stride fragments. Re-apply
  `ghostty-vt-wrap-linkage.patch` and rebuild per the recipe above; the two real-wasm cases in
  `vendor-engine.test.ts` are what catch it.

The last three are the easy ones to lose. Nothing about transparency is visible on an opaque
config, which is what almost every developer runs; and a lone terminal blinking a filled block is
CORRECT, so the cursor regression only shows up with two panes open and only if someone looks.
And a paint that is never suspended looks exactly like upstream until somebody closes a pane at
the wrong moment. `vendor-engine.test.ts` fails on the missing markers of all four, the
`window-transparency` step asserts the live canvas's alpha, `terminal-cursor-focus` counts the lit
pixels in a cursor cell in both panes, and `terminal-resize-storm`'s §N24 phase hashes the canvas
every frame through eight left/right close rounds — those are the net.
