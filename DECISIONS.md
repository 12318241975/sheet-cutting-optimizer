# Decisions

Choices made where the brief is silent or left a question open. Newest at the bottom of each milestone.

## Milestone 0

- **Brief file.** The brief arrived as `Sheet Cutting Optimizer.md`; renamed to `BRIEF.md` as the brief instructs.
- **Repo is public** (user's choice, 2026-12-05). GitHub Pages on a private repo needs a paid plan.
- **Repo name** `sheet-cutting-optimizer`; Vite `base` is `/sheet-cutting-optimizer/`.
- **TypeScript 6.0, not 7.** The Vite template ships TS 7, but typescript-eslint supports only `<6.1`. Pinned `~6.0.3`.
- **ESLint instead of oxlint.** The template now ships oxlint; the brief asks for ESLint, so it was swapped.
- **Known audit warnings.** `vite-plugin-pwa@2` → `workbox-build` → `glob`/`minimatch` has moderate advisories. Build-time only (never shipped to the browser); the only "fix" downgrades the PWA plugin a major version. Accepted.
- **Orientation convention.** Input `A x B` means `w = A` (x extent) and `h = B` (y extent). x right, y down. A cut at `at` removes the kerf band `[at, at + kerf)`.
- **Cut tree is binary.** Each split node cuts once and has exactly two children (before / after the kerf). A strip of many pieces is a chain of splits. Leaves without a placement are leftover material.
- **Packer signature.** `pack(pieces, stock, settings)` as in the brief. Per-run choices (sort method, rotation, block grouping) travel in a `Settings` copy; a packer given `sort: 'all'` uses `'area'`.
- **Piece rotation override.** `Piece.canRotate` is optional; undefined follows the global setting.
- **Unplaced pieces** are `PieceInstance`s (uid `p1#0`, piece id) on the layout.
- **Lint boundary.** ESLint forbids `src/solver`, `src/cutTree`, `src/parser` from importing React, `.tsx` files or `src/ui`.
- **CI** runs lint, Prettier check, tests and build on every push; the deploy job runs only on `main`. Node 22 in CI.
- **PWA icons** are generated PNGs (192/512) of a cut sheet; no image dependency added.

## Shared solver foundation (before wave 1)

- **Multi-sheet driver** (`src/solver/common.ts` `packSheets`). Packers implement only "fill one sheet". The driver tries stock lines in Sheet priority order (skipping exhausted ones) and uses the first one that takes at least one piece. Pieces that fit nowhere go to Unplaced.
- **Last-sheet downsizing.** After packing, the last sheet is swapped for the smallest in-stock line that holds all its pieces. Skipped when priority is "the order listed".
- **Cut tree root = usable area** (sheet minus edge trim). The trim border is not counted as a cut.
- **Kerf at panel ends.** When less than one kerf of material remains after a cut, the far side is a zero-size leaf; the cut still counts.
- **Sort tie-breaks.** Ties fall back to input order, then instance number, so instances of one piece stay together.
- **Validator** (`tests/validator.ts`) also checks inventory limits, rotation permission, integer coordinates, and that the cut tree partitions the usable area with leaves matching placements.
- **Random jobs** use seeds 1000–1019 (mulberry32): 2–8 sizes, kerf 0–4.5 mm, trim 0–10 mm, mixed stock, some pieces non-rotatable, some oversize pieces.

## Milestone 1: parser and inputs

- **Spreadsheet paste.** A line with a tab is tab-separated columns. Otherwise, if the text before the first comma contains `x`/`X`/`×`/`*`, it is a size and the rest is the label. Otherwise, a line with commas is CSV columns. Column order: length, width, quantity, label (extra columns join into the label).
- **Header rows.** The first non-blank line is skipped (grey note) if it has letters and no digits, e.g. `Length\tWidth\tQty`. Such a line further down is an error.
- **Errors.** `1000x2000*` / `600x400x` (trailing separator) are errors; `600 400 4` (spaces only) is an error; `600x400x4 side panel` → "put a comma before the label"; a label on a sheet line is an error; `*` quantity on a piece is an error. Each line reports its first error only.
- **Limits.** Sizes 0.1 mm – 10 000 mm; quantity 1 – 10 000. No decimal comma (`600,5` is two columns).
- **Oversize check** subtracts edge trim and only counts the rotated fit if the piece may rotate.
- **Per-piece rotation override.** A "Rotate" checkbox per row in the parsed-pieces table, keyed by `size|label`, so it survives edits to other lines. Old keys are not pruned.
- **Enter key.** Plain Enter in a textarea inserts a newline and does not bubble; Enter in setting fields is blocked; there is no `<form>`. Ctrl/Cmd+Enter bubbles (reserved for a Solve shortcut).
- **Settings ranges.** Kerf 0–100 mm, trim 0–1000 mm, thickness empty = none. Invalid input marks the field red and reverts when the user leaves it.
- **Advanced panel** also holds "Block grouping pass" and "Improvement time (ms)", which exist in `Settings` but not in the brief's table.
- **Persistence.** Inputs, settings and rotation overrides persist in localStorage (`sco-inputs`); new settings fields fall back to defaults.
- **Colours and letters** belong to a piece size (orientation-independent): two lines with the same size share a colour and a letter.

## Wave 1: packers and cut tree

**Strip packer** (`src/solver/strip.ts`)

- A strip is cut into columns, a column into stacked pieces; a piece narrower than its column gets one trim cut (3 stages + trim).
- Each sheet is packed 6 ways (horizontal or vertical strips × opener policy best-efficiency / tall / flat); most placed area wins, then fewer cuts, then horizontal.
- Strip and column openers are the first remaining item (sort order) that fits; later items of any size may fill leftover space. Leftover collects in the last strip and at strip ends.

**Block grouping** (`src/solver/grouping.ts`, `withBlockGrouping(fill)`, algorithm-agnostic)

- Identical pieces merge into the c×r block (c·r ≤ n) that fits the usable area and scores best on count × √(short/long); remainders form further blocks.
- Block uid `blk:<first member uid>`; rotating a block transposes its grid; the block's leaf is replaced by a subtree (row cuts, then piece cuts).
- If any block stays unplaced, the sheet is retried with those blocks broken up, then with no blocks; the most placed area wins. Grouping never places less than the plain fill. Both strip and guillotine packers use it when `blockGrouping` is on.

**Guillotine best-fit** (`src/solver/guillotine.ts`)

- Piece goes top-left in the chosen free panel. Panel choice: least waste, then smallest short-side leftover, then top-most, left-most, unrotated first.
- SLAS: if the right leftover is wider than the bottom leftover is tall, cut vertically first; otherwise horizontally. Each sheet is also tried with the opposite rule (LLAS); more placed area wins, then fewer cuts.
- Free panels are never merged (would break the tree).

**Cut tree** (`src/cutTree/`)

- Cut level = 1 + direction changes from the root; parallel cuts in one panel share a level. Order: by level, then tree pre-order, so each cut follows the cut that released its panel.
- Cut-list distance is measured from the full sheet's top/left edge (trim included).
- Guillotine checker: trim the largest leftover band first, then take all separating cuts in the direction with more of them as a strip stack; cut right before the next piece (or right after the previous one if that would leave a sliver). Stress-tested on ~19 500 random cuttable layouts.
- Leftovers with a tree: each piece-free subtree is one leftover panel. Without a tree: maximal free rectangles (may overlap).
- Scrap = leftover that fits `minOffcut` in neither orientation. `touchesEdge` and utilization's sheet area use the usable area and the full sheet area respectively.

**Benchmark** (area sort): 2 sheets, 60.1 % utilization for every packer, which is the ceiling for this job (pieces 3.58 m², one sheet 2.98 m²). Sheet 1 is filled to ~94 %.

## Milestone 2: single solver and sheet view

- **Finishing check in the driver.** Before each new sheet, if all remaining pieces fit on one sheet, the smallest in-stock line that holds them all is used, even if it is larger than the priority's first choice. Without it, "smallest first" filled two 1000×2000 sheets at 53 % when one 1220×2440 holds everything at 72 %. Skipped for "the order listed".
- **M2 solves with strip packing + area sort** on the main thread; M3 replaces this with the portfolio in a Web Worker.
- **Sheet view.** Pieces show "letter label" and "w × h"; text shrinks to fit and hides in pieces too small for it (the full text stays in a hover tooltip). Hovering a piece highlights all pieces of that piece line on every sheet. Leftovers are hatched with dimensions; scrap is darker and unlabelled; edge trim is a dashed outline.
- **Stale result.** Editing inputs keeps the last result on screen with a "Solve again" note instead of clearing it.
- **Shortcut.** Ctrl/Cmd+Enter solves. `#autosolve` in the URL solves on load (used for headless screenshots).
- **Browser checks** use headless Edge screenshots, because Claude in Chrome can't drive Opera (the user's browser).

## Wave 1 review fixes

- **Last-sheet swap** now returns the freed sheet to stock and re-runs the fill for any pieces still unplaced (before, a piece could sit in Unplaced while the freed big sheet went unused).
- **Spreadsheet `600x400<TAB>4<TAB>label`** reads the second column as the quantity.
- **Header rows** are skipped only when the first line also has columns (tab or comma); a lone word like `side panel` is an error, not silently dropped.
- **Minimum side 1 mm** (was 0.1 mm). Absurd inputs like `0.1x0.1x10000` overflowed the recursive tree builders.
- **Validator** computes usable area and rotation rules itself (not from the solver under test), requires a cut tree when partial cuts are off, fails when an unplaced piece fits an unused in-stock sheet, and checks unique sheet ids. Tests of hand-built partial layouts opt out explicitly.
- **Invalid lines** show as a red line number in the gutter (reason in its tooltip) plus a red "Line N: reason" list under the box. A textarea can't colour single lines; this is how "inline in red" is met.
- **Deferred:** trim cuts and "resulting pieces" for strip/column cuts in the cut list (M5 export); pieces < 1 kerf from an edge flagged non-guillotine (M4 snapping removes such gaps); disjoint leftovers for scoring (M3).

## Wave 2 setup

- **jsPDF + svg2pdf.js added, loaded on demand** (user's choice, 2026-12-05). jsPDF is ~350 kB minified, over the brief's 200 kB "ask first" line. Both are imported dynamically inside the export functions only, so they stay out of the main bundle. Their npm install scripts were left blocked (not needed).
- **Wave 2 runs in parallel** (scoring/portfolio/worker, editor, export, MaxRects/Skyline). Milestones are still integrated, checked and committed in order: M3, then M4, then M5.
- **Improvement pass after first results.** The portfolio posts its options first (M3 target: 50 pieces in < 1 s); the 2 s randomized improvement pass runs afterwards and may update the options.

## MaxRects and Skyline packers (for partial cuts)

- Used only when partial cuts are allowed; they may produce sheets without a cut tree. Each sheet's tree is rebuilt with `buildCutTree`, so a result that happens to be guillotine-cuttable keeps one.
- Kerf: each piece is inflated by one kerf right/bottom inside a space one kerf larger than the usable area, so pieces may touch the far edges.
- MaxRects: best short-side fit; ties → longest side, top, left, unrotated. Free rects narrower than the smallest piece side + kerf are pruned.
- Skyline fills from the top edge down, trying bottom-left and min-waste per sheet; most placed area wins, then a guillotine-cuttable result.
- A size that fails on a sheet is skipped for the rest of that sheet. Both use block grouping when on.
- Density on an over-full single sheet (10 seeds): guillotine 95.0 % (all cuttable), MaxRects 95.5 % (29/70 cuttable), Skyline 94.4 % (42/70).

## Milestone 3: all algorithms, scoring, multiple options

**Scoring** (`src/solver/scoring.ts`). Every term is normalised to 0–1:
`total = wU·U + wS·S + wC·C + wG·G + wQ·Q − wP·P − wStop·stops − wPlunge·plunges − 1000·unplaced`

- U = placed area ÷ full area of sheets used.
- S = min(1, minSheets ÷ sheetsUsed), where minSheets = ceil(total piece area ÷ largest stock sheet area).
- C = clamp(2 − cuts/pieces, 0, 1), so 1 at one cut per piece.
- G = share of repeatable pieces with an identical neighbour (same id or same size, within kerf + 1 mm, sharing at least half the shorter facing edge).
- Q = largest leftover ÷ total leftover. Leftovers are disjoint: tree panels, or a disjoint decomposition without a tree.
- P = share of leftover area in panels not touching the usable area's edge.
- Each unplaced piece costs 1000, so a layout placing fewer pieces never ranks higher.
- The tie-breakers can move the total by at most 0.3; the score card shows each term's raw value and points.

**Portfolio** (`src/solver/portfolio.ts`)

- Runs packers × sorts (or only the chosen sort) × rotation on/off × grouping on/off: 56 runs with partial cuts off. Rotation-off and grouping-off runs are skipped when they can't differ.
- **Near-duplicates.** The brief's literal "same pieces on the same sheets within 1 %" would collapse every one-sheet job into one option. The signature is therefore: per sheet, stock + sorted piece ids, utilization to 1 %, cut count, offcut quality in 2 % steps, and unplaced count. The higher-scoring duplicate is kept.
- **Selection.** The best total comes first. Then come the winners of Best utilization, Fewest cuts, Best offcuts (Q − P) and Fewest sheets, plus the best guillotine option when any candidate isn't guillotine. Remaining slots fill by total, preferring a different sheet assignment or cut count.

**Improvement and worker**

- **Improvement** hill-climbs the top option for `improveMs` (2 s). It swaps neighbours, moves a run of one piece line, swaps two pieces, or fixes one line's orientation. It uses a seeded RNG. Gains are small (≤ 0.01 on the total) and the sheet count never changed in tests.
- **Worker.** One worker per solve; Solve again cancels by terminating it. Results post as soon as the portfolio finishes (50 pieces ≈ 20 ms, 200 pieces ≈ 115 ms), then "improved" if the pass beats the best. Without `Worker` (tests), a synchronous fallback runs without the improvement pass.
- **Option cards** draw their own light thumbnails (rects only, up to 6 sheets + "+N"); the score breakdown is in a `<details>` per card. Changing options resets to the first after an improvement arrives.

## Milestone 4: manual editor

- **Invalid drop.** The piece goes to the snapped spot if valid, else the nearest valid spot within the piece's long side (≥ 40 screen px), else back to where the drag started. A notice says which happened.
- **Snapping.** 8 screen px, never less than one kerf. Targets: usable-area edges, one kerf from facing neighbours, and edge alignment with any piece. Gaps of 0 < g ≤ kerf to a usable edge are always closed (so a piece is never left a sliver off an edge). Arrow nudges (1 mm, Shift 10 mm) are exact.
- **Rotation** turns about the piece's top-left corner, then closes edge gaps; it is rejected with a notice if the result collides or the piece may not rotate.
- **Navigation.** Ctrl/Cmd+wheel zooms around the cursor; −/+/Fit buttons. Dragging empty space (or the middle button, or Space+drag) pans. Shift+drag or the "Box select" toggle draws a selection box; Shift/Ctrl-click toggles selection.
- **Sheets** sit in one scrolling area (not tabs) so pieces can be dragged between them. The tray has a "Place" button per size (first free spot) and "Add sheet" / "Remove empty sheet".
- **Locking.** L or the toolbar locks a piece (dashed outline, "L" mark); locked pieces can't be moved. This is the basis for "Re-solve the rest" (M6).
- **Validity vs guillotine.** "Valid" covers geometry only (overlap / off sheet) and blocks export. A non-guillotine sheet with partial cuts off shows a warning with "Switch to Stop cuts" but does not block export.
- **Cut trees.** Edited sheets get their tree rebuilt after each edit; untouched sheets keep the solver's tree. History keeps 200 steps; Reset is itself undoable.
- **Improvement vs editing.** Once the user has made an edit, an "improved" result from the background pass no longer replaces the layout being edited.
- **Results view removed.** The editor's live stats and Unplaced tray replace the read-only results view from M2; the read-only `SheetView` remains for reuse.

## Milestone 5: export

- **Paper and scale.** A4 by default, 10 mm margins; portrait or landscape per sheet. The sheet is drawn in real mm at the largest standard scale that fits (1:5, 1:10, 1:20, 1:25, 1:50; 1:100 as a last resort). A 1220 × 2440 sheet prints at 1:20. A header scale bar gives a round length for checking the print with a ruler.
- **Dimensions.** Overall width and height with arrows; level-1 and level-2 cut positions as baseline dimensions along the top (V cuts) and left (H cuts), measured from the sheet edge.
- **Cut lines.** Level 1 is 0.7 mm, level 2 is 0.4 mm, deeper is 0.25 mm. Numbers sit in circles along each cut.
- **Cut list columns.** `#`, Dir (H/V), From edge (from the uncut sheet's top/left edge), From panel (the fence setting from the panel being cut), Length, Releases. Releases names pieces ("A 600 × 400"), strips/panels for later cuts, or offcut/waste. A footer explains both distances and which side the kerf comes off.
- **Edge trim** is one note row before cut 1: "0. Trim all four edges by N mm first (leaves W × H)".
- **Long cut lists** continue on extra pages with the header repeated.
- **Summary page** comes first in the full PDF; it is also available alone.
- **PNGs.** 300 dpi, one per page, downloaded one after another (no zip).
- **Partial-cut drawing.** Solid / dashed with stop tick / dotted styles, and the Type, Start, Stop columns, are built in and switch on `CutSegment.type`.
- **Export is blocked** only while the editor reports overlaps or off-sheet pieces.
- **Lazy loading.** Export code and jsPDF are loaded on the first export. The PWA still precaches those chunks so export works offline; this makes the offline install bigger, not the first load.
- **Project JSON v1** (`app`, `version`, `savedAt`, `name`, `piecesText`, `stockText`, `settings`, `rotationOverrides`, `layout`, `solverLayout`). Loading restores the inputs and the edited layout as a single option. Missing settings fall back to defaults; newer versions and other apps' files are rejected with a clear message. The project name is kept with the other inputs in localStorage.

## Milestone 6: polish

- **Re-solve the rest** (`src/solver/resolve.ts`). Locked pieces stay exactly in place. On a sheet whose locked pieces are guillotine-cuttable, each free panel of that tree is filled (largest first) and grafted into the tree, so the sheet stays guillotine-cuttable. Otherwise the free space is split into disjoint rectangles and the sheet has no tree. Sheets left empty are dropped. Leftover pieces go onto new sheets within the remaining inventory. Guillotine and strip fills × grouping × sorts are tried, and the best score wins. The result is applied to the editor as one undo step.
- **Offcuts back into inventory.** The open question (automatic or not) is unanswered, so this is an explicit button. "Add N usable offcuts to inventory" appends the current layout's usable offcuts to the sheet inventory, grouped by size, as `W x H x n` lines (long side first). Nothing happens automatically.
- **Shortcuts.** Ctrl+Enter solve, Ctrl+S save project, Ctrl+O load project, Ctrl+P export PDF (replaces the browser's print), and `?` (not while typing) opens the shortcuts list; a "?" button in the header opens it too. App shortcuts click the export panel's own buttons, so disabled states and status messages stay consistent.

## Wave 2 review fixes

- **Scoring: utilization dominates.** `total = wU·U + k·T − 1000·unplaced`, where T is the weighted tie-breaker sum and k = 0.01·wU / Σ|tie-breaker weights|. Together the tie-breakers move the total by at most 1 point of utilization, so a layout more than 1 point fuller always ranks higher. This replaces "at most 0.3". Stop/plunge cuts count as a share of all cuts. S (sheets used) is only a tie-breaker. Cards show points to 4 decimals.
- **Near-duplicates:** same sheet assignment, U within 1 point, cuts within ±10 %, and under 30 % of pieces moved. "Moved" ignores strip order, sheet order and cut-plan-only differences.
- **Option filling** uses only candidates that place the most pieces and are visibly different (≥ 30 % moved) from every chosen option. A different algorithm or first-cut direction is preferred. Fewer cards are shown if there aren't enough.
- **Edits per option.** Switching option cards keeps the edits of the option being left; coming back restores them as one undo step on top of that option's solver result. An "improved" result no longer replaces the options once the user has edited or picked a card other than the first.
- **Loading a project** works everything out before changing any state, never trusts stored cut trees (it rebuilds them from placements), and rejects layouts that don't match the saved pieces and stock. "Reset to solver result" after loading returns to the saved solver layout.
- **Last session** (inputs, result and edits) is saved to localStorage (`sco-session`) as a project file and reopened on the next visit. A corrupt entry is ignored.
- **Editor:** a move of a piece with an unknown size is refused instead of dropping the piece. Shortcuts keep working after ticking a checkbox (only text fields count as typing).

## User changes (2026-12-05)

- **Cutting sheet = diagram only.** The legend, cut list and offcut tables are no longer printed beside the drawing; the drawing (with its dimension lines and numbered cuts) fills the page at the largest scale that fits. The tables still exist behind `cutList: true` in the export context. The summary page is unchanged.
- **Cut numbers at the starting end.** Each cut's number sits where the saw enters: the top end of a vertical cut, the left end of a horizontal cut (slid inwards along the cut if numbers would overlap).
- **Default kerf is 0 mm** (was 3 mm). A kerf saved in the browser from an earlier visit still applies until changed.

## Dark theme (2026-12-05)

- The website uses a dark theme (`color-scheme: dark`, page #12161c, panels #1b2028, text #e4e7eb, accent blue #5b8def). Colours were remapped one-for-one from the light palette, so every state (error, warning, selected, locked) keeps its meaning. The board colour and piece colours in the editor are unchanged so the sheet looks like the real board.
- Exported PDFs and PNGs stay black on white: they are standalone SVG strings and don't use the app's CSS.

## Printed cutting sheets (simplified)

- **No cut numbers, one line weight.** Cuts are drawn as plain lines, all the same weight; full / stop / plunge cuts still differ by solid / dashed / dotted.
- **Cut position marks on the nearer side.** A vertical cut's position is marked above the sheet if its cut line is nearer the top edge, otherwise below; a horizontal cut's on the left or right the same way. Values are always measured from the sheet's left (V) or top (H) edge, and the footer says so. Each side lays out (staggers / drops) its own marks; the overall width and height stay on the top and left.
- **Piece legend instead of sizes on pieces.** Pieces show only their letter; a legend on each sheet page lists letter, size, quantity on this sheet and label. It goes beside or under the drawing, whichever keeps the larger scale (beside on landscape pages, under on portrait on a tie). It is always printed; the cut list / offcut tables stay behind `cutList: true`.
- **No summary page.** PDF and PNG exports contain only the cutting sheets; the "Summary PDF" button is gone. `summarySvg` and `exportPages(..., { summary: true })` remain for code that asks for it.
- **Printed pages stay black on white.** They are standalone SVG strings with presentation attributes only, so the dark website theme does not affect them.

## Editor legend (2026-12-05)

- The editor draws only each piece's letter (larger, dark on the piece colour). Sizes are no longer printed on pieces or offcuts; an offcut's size shows on hover.
- A legend at the top of the editor sidebar lists every piece size: colour swatch, letter, label, size in mm, and placed / required (red when short).
- Hovering a piece in the editor no longer highlights every piece of the same size (the letters make that clear; the highlight was distracting).

## Inputs and offcuts (2026-12-05)

- Pieces and sheet inventory boxes start empty (the grey placeholder hint remains). Default improvement time is 3000 ms.
- Saved browser state moved to version 2: the old example text, the 3 mm kerf and the 2000 ms improvement time are cleared only if untouched; anything the user changed is kept. The last-session key became `sco-session-v2`, so a session saved by an older version is not reopened.
- "Copy offcut sizes" next to "Add usable offcuts to inventory" copies the same `WxHxQty` lines that "Add" appends (e.g. `600x400x2`), so they paste straight into the sheet inventory (falls back to a prompt to copy by hand).
- The cutting-sheet footer no longer prints the "Print at 100 %" / kerf line; only the note on how cut positions are measured remains. The header's scale bar still lets the drawing be checked.
- Holding Shift puts the editor in box-select mode: the cursor is a crosshair everywhere and a Shift-drag starting on a piece draws a selection box instead of moving the piece. Shift-click (no drag) on a piece still adds or removes it; Ctrl-click also toggles and still drags.

## Thickness and partial-cut note (2026-12-06)

- The "Sheet thickness" field is removed from Settings (it changed no results). `Settings.thickness` stays in the data model as null so older project files still load.
- On a cutting sheet whose layout needs partial cuts, the note now reads "This sheet requires stop cuts."

## Partial cuts

- Cut segments of any sheet come from `sheetSegments` (`src/cutTree/segments.ts`): the cut tree's full cuts when the sheet has a tree or one can be rebuilt, else segments derived from the piece edges. Score, sheet stats, editor and cutting sheets all read it, so drawing and counts match.
- Derived cut lines sit on the tree's kerf convention (left/top edge at `p - kerf`, right/bottom edge at `p + size`), so a shared edge of two pieces one kerf apart is one line; edges on the usable-area border need no cut.
- Each line is extended through leftover material until its kerf band would enter a piece (it then ends on that piece's facing cut line) or reaches the border; collinear edges in one free run merge into one maximal segment.
- Types are assigned in cutting order, greedily: an end is anchored on the border or on a cut already made (within one kerf). Full = both ends anchored, stop = one (drawn from the anchored end to where the blade stops), plunge = none. Full cuts are taken first; among stops, ones at least `minStopCut` long, then the one that anchors the most other cut ends, then the longest.
- A cut that ends on an earlier stop cut counts as full (it runs edge to edge of the material it splits). On a circular saw its end may still overcut past that stop cut; the cutting-sheet stop-cut note covers finishing such corners by hand.
- Because a cut may start from any earlier cut, plunge cuts practically never arise from piece edges (every line ends on the border or another cut line); Any therefore rarely differs from Stop cuts. The plunge type, styling and scoring stay in place.
- Stop cuts shorter than `minStopCut` are not allowed at either partial level: such layouts are dropped from the portfolio (`fitsPartialLevel`), skipped by the improvement pass and lose to fitting layouts in Re-solve the rest. At Stop cuts, layouts needing plunge cuts are dropped too. In the editor they are flagged, not blocked.
- `sheetStats.cutCount` for a sheet without a tree is now the number of derived segments (was a rough 2 per piece).
- With partial cuts on, MaxRects and Skyline join the portfolio, the improvement pass and Re-solve the rest. The strip and guillotine runs stay identical to Off and pass the level filter, so the best utilization shown never drops as the level loosens (near-duplicates share their sheet assignment and so their utilization). The top-scored option's utilization may still differ by under the one-point tie-break band.
- At Off nothing is filtered and the packers are unchanged.
- Cutting sheets: without a tree, partial levels draw the derived cuts (full solid, stop dashed with a tick, plunge dotted) and mark every cut position plus where each stop or plunge cut starts and stops inside the sheet. At Off a sheet without a tree still draws no cuts and marks piece edges, with the "needs partial cuts" warning.
- The partial-cut note is derived from the segments: "This sheet requires stop cuts.", "This sheet requires stop and plunge cuts." or "This sheet requires plunge cuts."; none when the sheet needs no partial cut.
- Editor: with partial cuts on, the stats show Stop cuts and Plunge cuts (red when a stop cut is too short or plunges are not allowed), and the partial-cuts banner gives the counts and names the problem.
