# Sheet Cutting Optimizer

Dec 5, 2026 · @Kai

## Overview

Build a browser-based tool that plans how to cut rectangular MDF pieces from a stock of MDF sheets. It uses the most material it can, keeps cuts simple, lets the team rearrange the result by hand, and exports a dimensioned cutting sheet as PNG or PDF.

This is a 2D guillotine cutting-stock problem. A guillotine cut runs straight across a sheet or sub-panel, edge to edge, which is how a table saw, track saw or panel saw cuts MDF. The exact optimum is impractical beyond a few dozen pieces, so the tool runs several fast heuristics and keeps the best results. Expected sheet utilization is 85–95% on typical jobs.

**How to use this brief:** export this doc as Markdown, save it as BRIEF.md in an empty project folder, open Claude Code in that folder, and paste the kickoff prompt from Instructions for Claude Code.

## Instructions for Claude Code

This brief is the spec. Read all of it before writing code. Where it is silent, pick the simplest option and record the choice in `DECISIONS.md`.

**Kickoff prompt** (paste into Claude Code, run from the folder that holds BRIEF.md):

```
Read BRIEF.md in full. It is the spec for the Sheet Cutting Optimizer, a static web app hosted on GitHub Pages. Start with Milestone 0 in the brief's Instructions section, then work through the Milestones in order. Before each milestone, show me a short plan. After it, run the tests and the milestone's check, commit, and summarize what changed. Use the subagent jobs in the brief where they fit. Use the brief's defaults for every open question and log your choices in DECISIONS.md.
```

**Milestone 0: project setup**

1. Create a Vite + React + TypeScript project with Vitest, ESLint and Prettier.
2. Initialize git, create the GitHub repo with `gh repo create` (private unless told otherwise) and push.
3. Add a GitHub Actions workflow that runs lint and tests on every push and deploys `main` to GitHub Pages. Set Vite's `base` to the repo name.
4. Add `vite-plugin-pwa` so the site can be installed and works offline.
5. Write `src/types.ts`: Piece, SheetStock, Settings, Placement, CutSegment, Sheet, Layout, ScoreBreakdown, and a `Packer` interface, `pack(pieces, stock, settings) → Layout`. All other code builds against these types; change them only on purpose.
6. Add a `README.md` (run, test, deploy) and an empty `DECISIONS.md`.
   - Check: the placeholder app loads at the GitHub Pages URL and CI is green.

**Working rules**

- Store lengths internally as integers in 0.1 mm; show mm everywhere in the UI.
- Write tests first for the parser, packers, cut list and guillotine checker. Every packer test also runs one shared validator: no overlaps, every piece inside its sheet, kerf and edge trim respected, piece counts match the input.
- Commit after each finished step with a clear message. Never commit failing tests.
- Solver code never imports UI code.
- Ask before adding a backend or login, adding a dependency over 200 kB, or going beyond this brief's scope.
- At the end of each milestone, open the app in a browser, use it, and fix what's broken before moving on.

## Parallel work with subagents

Subagents can build separate modules at the same time once Milestone 0 has fixed `src/types.ts`. Before that, each would invent its own data model. Give each job its own folder and its own tests so no two jobs edit the same files.

| Job | Owns | Starts after | Done when |
| --- | --- | --- | --- |
| Parser + inputs panel | `src/parser`, `src/ui/inputs` | M0 | Every parsing rule has a passing test |
| Strip packer + block grouping | `src/solver/strip.ts`, `grouping.ts` | M0 | Validator passes on the benchmark and 20 random jobs |
| Guillotine best-fit packer | `src/solver/guillotine.ts` | M0 | Same as above |
| MaxRects + Skyline packers | `src/solver/maxrects.ts`, `skyline.ts` | M0 | Same as above; wired in at the partial cuts step |
| Cut tree, cut list, guillotine checker | `src/cutTree` | M0 | Produces an ordered cut list for any valid layout |
| Test fixtures + benchmark runner | `tests/fixtures`, `bench/` | M0 | Benchmark plus 20 random jobs, with a results table |
| Scoring + portfolio + Web Worker | `src/solver/scoring.ts`, `portfolio.ts` | One packer done | Top N distinct options for 200 pieces in under 3 s |
| Sheet view + manual editor | `src/ui/editor` | M0 (uses fixture layouts) | Drag, rotate, snap, collision and undo all work |
| PDF/PNG export | `src/export` | Cut list module | Printed at 100%, dimensions measure true |
| Reviewer (read-only) | Nothing | End of each wave | Report of bugs and gaps against this brief |

Run the jobs in three waves:

1. **After M0:** parser, the three packer jobs, cut tree and fixtures in parallel.
2. **Next:** scoring/portfolio, editor and export in parallel.
3. **After each wave:** the reviewer checks the work against this brief; the main session merges, runs the full test suite and fixes conflicts.

The main session stays the integrator. It hands out jobs, merges results, and alone edits `src/types.ts` and the app shell. Run at most 4 subagents at once to keep merges manageable.

## Inputs

Both lists use one line per size, written as `length x width x quantity`.

**Required pieces** (one per line, optional label after a comma):

```
600x400x4, side panel
300x300x10
150x75x24, spacer
```

**Sheet inventory** (same format; quantity may be `*` for unlimited):

```
1220x2440x3
1000x2000x*
```

Parsing rules:

- Enter/Return separates entries: each new line is a new size. Blank lines are ignored, and pressing Enter in an input box never triggers Solve.
- Accept `x`, `X`, `×` or `*` as separators and ignore spaces.
- Quantity defaults to 1 if left off (`600x400`).
- Show invalid lines inline in red with the reason; never silently drop them.
- Also allow pasting from a spreadsheet (tab- or comma-separated columns).
- Flag any piece that is larger than every sheet in both orientations.

**Settings:**

| Setting | Default | Notes |
| --- | --- | --- |
| Units | mm | Fixed: all input, display and export in mm |
| Kerf (blade/wire width) | 3 mm | Added between adjacent pieces; 3 mm suits most saw blades |
| Edge trim | 0 mm | Unusable border on each sheet edge; raise to 5–10 mm if factory edges are damaged |
| Allow rotation | On | Plain MDF has no grain; per-piece override for melamine-faced or veneered boards |
| Sheet thickness | Optional | Only used to report volume; all sheets are the same thickness (confirmed) |
| Sheet priority | Smallest first | Or largest first, or the order listed |
| Number of options shown | 3 | 1–6 |

## Solver

By default every layout is guillotine-cuttable: it can be produced by a sequence of straight, full-length cuts. The Partial cuts option below relaxes this when it saves material. The solver stores each sheet as a cut tree (each node is a panel split once, horizontally or vertically), so the cut order and dimensions fall straight out of the data.

**Algorithms** (implement behind one interface so more can be added):

1. **Strip / shelf packing (default).** Cut the sheet into full-width strips, then cut each strip into pieces. Pieces of the same size are packed side by side in the same strip, so one strip cut releases a row of identical parts. Simplest to cut by hand.
2. **Guillotine best-fit.** Place each piece in the free panel that leaves the least waste, then split the leftover with the rule that keeps the larger offcut whole (shorter-leftover-axis split).
3. **Block grouping pass.** Before placing, merge identical pieces into rectangular blocks (e.g. 10 spacers become a 5×2 block) and place the block as one unit. Run it ahead of either algorithm above.
4. **Randomized improvement (optional, later).** Shuffle order and rotations around the best result for a fixed time budget (default 2 s) and keep any improvement.

**Sort methods** (user-selectable dropdown, plus "Try all"):

| Sort | Typical effect |
| --- | --- |
| Area, largest first | Good default utilization |
| Longest side first | Handles long thin pieces well |
| Perimeter, largest first | Balanced between the two above |
| Width, then height | Produces tidy strips |
| Height, then width | Tidy strips in the other direction |
| Quantity, most first | Maximizes grouping of identical pieces |
| Input order | Respects the team's own priority |

Multi-sheet rule: fill one sheet at a time, choosing the sheet size by the Sheet priority setting, and respect inventory limits. Any piece that does not fit goes to an **Unplaced** list rather than failing the run.

**Partial cuts (option, off by default).** An "Allow partial cuts" setting lets the solver use stop cuts. A stop cut starts at an edge or an existing cut and ends part-way across a panel. The solver should use them only when they clearly raise utilization.

- Three levels in a dropdown:
  - **Off:** strict guillotine (default).
  - **Stop cuts:** a cut may enter from an edge or an existing cut and stop part-way, leaving an L-shaped notch.
  - **Any:** free rectangle packing, interior plunge cuts included, for CNC routing.
- Algorithms: with partial cuts on, add MaxRects (best short-side fit) and Skyline packers to the portfolio. Keep the guillotine algorithms running too, so the options can be compared directly.
- Data model: a cut tree no longer describes every layout. Store placements, then derive a cut list of line segments (start, end, type: full / stop / plunge) by merging the collinear shared edges of pieces.
- Minimum stop-cut length: default 50 mm, set in Settings. Shorter stop cuts are not allowed.
- Scoring: each stop cut costs 0.03 and each plunge cut 0.05, so a partial cut wins only if it saves real material. Option cards show "Partial cuts: N", and the best guillotine-only option is always among those shown.
- A circular blade overcuts past the point where a stop cut should end, so on a table or track saw each stop cut gets a note to finish the corner with a jigsaw or handsaw. On a CNC router, inside corners keep a radius equal to the bit radius.

## Scoring

Each candidate layout gets one weighted score. Utilization dominates, and the other terms break ties between layouts that use material about equally. Weights live in one config object and are adjustable in an "Advanced" panel.

| Term | What it measures | Default weight |
| --- | --- | --- |
| Utilization | Placed piece area ÷ area of sheets used | 1.00 (primary) |
| Sheets used | Fewer sheets is better | 0.10 |
| Cut count | Number of guillotine cuts; fewer is easier | 0.05 |
| Grouping | Share of identical pieces that sit next to an identical neighbour | 0.05 |
| Offcut quality | Largest single leftover rectangle ÷ total leftover | 0.05 |
| Offcut position | Penalty for leftover panels not touching a sheet edge | 0.05 |

Rules for offcuts:

- Leftovers should collect along one edge or corner of the sheet, not as holes in the middle.
- Count a leftover panel smaller than a set minimum (default 50 × 50 mm) as scrap, not usable offcut.
- List usable offcuts with dimensions so they can go back into inventory.

Show each term's raw value in the UI next to the total, so the team can see why one option outranks another.

## Multiple solutions

One click on **Solve** runs a portfolio of every algorithm × every sort method × rotation on/off (about 30 runs), plus the randomized pass. It then shows the top N distinct layouts.

- Drop near-duplicates: two layouts count as the same if they place the same pieces on the same sheets within 1% utilization.
- Show options as side-by-side cards: a thumbnail of each sheet, utilization %, sheets used, cut count, and which algorithm and sort produced it.
- Label standout options, e.g. "Best utilization", "Fewest cuts", "Best offcuts", so there is a real choice and not three near-copies.
- If the user picked one sort method, run only that sort, but still across all algorithms.
- Run solving in a Web Worker with a progress bar so the page never freezes; target under 3 s for 200 pieces.

## Visual output and manual editor

The selected option opens in an editor that draws each sheet to scale in SVG. Each piece size gets its own colour and shows its label and dimensions.

**Viewing**

- Tabs or a scrolling column, one per sheet; zoom and pan.
- Hover a piece to highlight every piece of the same size on every sheet.
- Leftover panels show hatched with their dimensions; scrap shows darker.

**Editing**

- Drag a piece to move it; press `R` or double-click to rotate it 90°.
- Snap to sheet edges and to neighbouring pieces, with kerf spacing applied automatically.
- Overlaps or pieces off the sheet turn red; exporting is blocked until they are fixed.
- Drag a piece to another sheet, or to and from the Unplaced tray.
- Select several pieces and move them as a group.
- Undo/redo (Ctrl+Z / Ctrl+Shift+Z) and a "Reset to solver result" button.
- "Re-solve the rest": lock the pieces the user has placed, then let the solver fill the remaining space.
- Live stats update while editing: utilization, cut count, offcuts.

**Guillotine check:** after every edit, check whether the layout can still be cut with straight full-length cuts. With partial cuts Off, a layout that fails this check shows a warning and offers to switch to Stop cuts. With partial cuts allowed, the check instead counts the stop and plunge cuts and flags any shorter than the minimum length.

## Export

Export turns the current layout into shop-floor cutting sheets: a multi-page PDF (one sheet per page) or one PNG per sheet.

Each page shows:

- The sheet drawn to scale, black on white, readable when printed in greyscale. Piece colours become light fills.
- **Dimension lines** with arrows and values: overall sheet size, every strip or cut position measured from the sheet edge, and each piece's length × width.
- **Numbered cuts** in order (1, 2, 3…) taken from the cut tree. First-level cuts are drawn heavier than second-level ones.
- Piece labels, with matching pieces sharing a letter (A, B, C…).
- A header with the project name, date, sheet size, sheet x of y, units and kerf.
- A cut list table under the drawing: cut number, direction, distance from edge, resulting pieces.
- Usable offcuts listed with dimensions.

When partial cuts are used, each cutting sheet also:

- Draws full cuts solid, stop cuts dashed with a perpendicular tick where the cut stops, and plunge cuts dotted.
- Dimensions where each stop cut starts and stops, measured from the sheet edge.
- Adds a Type column (full / stop / plunge) and start and stop coordinates to the cut list.
- Orders the cuts so full cuts come first wherever possible, with each stop cut after the cuts it depends on.

Also offer a one-page summary: piece totals, sheets used, overall utilization, and any unplaced pieces. Offer "Save project" / "Load project" as JSON so a layout can be reopened and edited later.

## Tech stack and architecture

Build it as a static single-page web app, so the team can open it from a link with no install and no server.

| Layer | Choice |
| --- | --- |
| Language / UI | TypeScript + React (Vite) |
| Drawing and editing | SVG rendered by React; drag via pointer events |
| Solver | Pure TypeScript module, run in a Web Worker |
| PDF export | jsPDF + svg2pdf.js (vector output) |
| PNG export | SVG drawn to canvas at 300 dpi |
| State | Zustand (or React context) with undo/redo history |
| Storage | Project JSON file; last session in localStorage |
| Tests | Vitest for parser, solver and guillotine checker |
| Hosting | GitHub Pages, deployed automatically on each push; installable as an offline app (PWA) |

Keep it modular: `parser`, `solver/` (one file per algorithm plus `scoring`), `cutTree` (build cuts, check guillotine), `editor/`, `export/`. The solver must not import any UI code, so it can be tested and reused on its own.

Core data model: a **Layout** holds **Sheets**; each Sheet holds a cut tree whose leaves are **Placements** (piece id, x, y, w, h, rotated). Coordinates are integers in 0.1 mm to avoid floating-point drift.

## Milestones

Build in this order and finish each milestone with its checks passing before starting the next.

1. **Parser and data model.** Inputs panel with validation and settings.
   - Check: every example in Inputs parses; bad lines show a clear error.
2. **Single-algorithm solver + sheet view.** Strip packing with the area sort, drawn read-only.
   - Check: no overlaps, every piece inside its sheet, kerf respected, unit tests pass.
3. **All algorithms, sort options, scoring, multiple options.**
   - Check: 50 mixed pieces solve in under 1 s; options are visibly different; scores are shown.
4. **Manual editor.** Drag, rotate, snap, collision, undo, Unplaced tray, guillotine warning.
   - Check: a piece can't be dropped overlapping another; undo restores the exact previous state.
5. **Export.** PDF and PNG with dimensions, numbered cuts and cut list.
   - Check: printed at 100%, a dimension measured with a ruler matches the drawing's scale; every cut in the list matches the drawing.
6. **Polish.** Save/load JSON, re-solve the rest, keyboard shortcuts, offcuts back into inventory.

**Benchmark job for testing:** sheets `1220x2440x5`, pieces `600x400x6`, `300x300x12`, `150x75x30`, `900x200x4`, kerf 3 mm. Record utilization and cut count for each option and compare against a manual layout from the team.

**Partial cuts** come as a final step after milestone 6, once the guillotine version is solid. Check: run the benchmark job with each level (Off, Stop cuts, Any). Utilization should never drop as the level loosens, and every stop cut in the export should match the drawing.

## Open questions

The defaults above apply unless the team decides otherwise.

- [ ] What is the shortest stop cut the team can make cleanly? This sets the partial-cut minimum (default 50 mm).
- [ ] How is the MDF cut (table saw, track saw, panel saw, CNC router)? This sets the kerf and the default partial-cuts level.
- [ ] Is any of the MDF melamine-faced or veneered, so some pieces can't rotate?
- [ ] Should leftover offcuts go back into inventory automatically for the next job?
- [ ] Should the GitHub repo and site be public, or private to the team?
