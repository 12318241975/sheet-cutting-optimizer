/**
 * Guillotine checker: rebuild a cut tree from bare placements.
 *
 * Recursive panel splitting. For each panel:
 * 1. No pieces → leftover leaf. One piece filling the panel → piece leaf.
 * 2. Trim: if the pieces' bounding box is smaller than the panel, cut off the
 *    leftover band on that side (largest band first, so the bigger offcut
 *    stays whole). A band in front of the pieces is cut at `p.x - kerf`; a
 *    band behind them at `p.x + p.w` (the kerf may run past the panel end and
 *    leave a zero-size leftover).
 * 3. Otherwise find the edge-to-edge cuts that cross no piece, in both
 *    directions. A cut goes right before the next piece (`p.x - kerf`), so the
 *    panel after it starts flush and any slack sits behind the pieces before
 *    it, where step 2 trims it. Take all cuts in the direction with more of
 *    them (a stack of strips) and recurse into each strip.
 *
 * Safety rule (kerf > 0): never start a panel where a piece sits 1..kerf
 * units behind the panel's leading edge. No later cut could take that sliver
 * off, so such a cut is skipped (or moved to right after the previous piece).
 * With that rule the greedy choice does not strand pieces that a different
 * cut order could have reached. A panel with ≥ 2 pieces and no usable cut
 * makes the layout non-guillotine → null.
 */
import { leaf, splitRect } from '../solver/common'
import type { CutDirection, CutNode, Len, Placement, Rect, Settings, Sheet } from '../types'

/** The usable area of a sheet: the sheet minus edge trim on every side. */
export function usableRect(sheet: { w: Len; h: Len }, settings: Pick<Settings, 'edgeTrim'>): Rect {
  const t = settings.edgeTrim
  return { x: t, y: t, w: Math.max(0, sheet.w - 2 * t), h: Math.max(0, sheet.h - 2 * t) }
}

const start = (r: Rect, d: CutDirection) => (d === 'v' ? r.x : r.y)
const size = (r: Rect, d: CutDirection) => (d === 'v' ? r.w : r.h)
const end = (r: Rect, d: CutDirection) => start(r, d) + size(r, d)

function split(r: Rect, dir: CutDirection, at: Len, a: CutNode, b: CutNode): CutNode {
  return { kind: 'split', x: r.x, y: r.y, w: r.w, h: r.h, dir, at, children: [a, b] }
}

/** Would a panel starting at `from` leave every piece flush or with more than a kerf in front? */
function safeStart(ps: Placement[], d: CutDirection, from: Len, kerf: Len): boolean {
  for (const p of ps) {
    const slack = start(p, d) - from
    if (slack !== 0 && slack <= kerf) return false
  }
  return true
}

interface Strips {
  cuts: Len[]
  /** groups[i] lies before cuts[i]; the last group after the last cut. */
  groups: Placement[][]
}

/** Edge-to-edge cuts in one direction that cross no piece and strand no sliver. */
function separatingCuts(ps: Placement[], d: CutDirection, kerf: Len): Strips {
  const sorted = [...ps].sort((a, b) => start(a, d) - start(b, d))
  // Raw groups: maximal runs of pieces whose spans overlap or sit closer than a kerf.
  const raw: { ps: Placement[]; lo: Len; hi: Len }[] = []
  for (const p of sorted) {
    const last = raw[raw.length - 1]
    if (last && start(p, d) - kerf < last.hi) {
      last.ps.push(p)
      last.hi = Math.max(last.hi, end(p, d))
    } else raw.push({ ps: [p], lo: start(p, d), hi: end(p, d) })
  }
  const cuts: Len[] = []
  const groups: Placement[][] = [raw[0].ps]
  let hi = raw[0].hi
  for (let i = 1; i < raw.length; i++) {
    const g = raw[i]
    // Prefer cutting right before the next piece; else right after the last one.
    const at = [g.lo - kerf, hi].find((c) => safeStart(g.ps, d, c + kerf, kerf))
    if (at === undefined) {
      groups[groups.length - 1].push(...g.ps)
    } else {
      cuts.push(at)
      groups.push([...g.ps])
    }
    hi = Math.max(hi, g.hi)
  }
  return { cuts, groups }
}

function build(r: Rect, ps: Placement[], kerf: Len): CutNode | null {
  // 1. Leaves.
  if (ps.length === 0) return leaf(r)
  if (ps.length === 1) {
    const p = ps[0]
    if (p.x === r.x && p.y === r.y && p.w === r.w && p.h === r.h) return leaf(r, p.uid)
  }

  // 2. Trim leftover bands around the pieces' bounding box.
  let best: { dir: CutDirection; at: Len; piecesAfter: boolean; waste: number } | null = null
  for (const d of ['v', 'h'] as const) {
    let lo = Infinity
    let hi = -Infinity
    for (const p of ps) {
      lo = Math.min(lo, start(p, d))
      hi = Math.max(hi, end(p, d))
    }
    const across = size(r, d === 'v' ? 'h' : 'v')
    const s = start(r, d)
    const e = end(r, d)
    if (lo > s) {
      const at = lo - kerf
      if (at <= s) return null // slack in front of a piece too thin to cut off
      const waste = (at - s) * across
      if (safeStart(ps, d, lo, kerf) && (!best || waste > best.waste))
        best = { dir: d, at, piecesAfter: true, waste }
    }
    if (hi < e) {
      const waste = (e - Math.min(hi + kerf, e)) * across
      if (!best || waste > best.waste) best = { dir: d, at: hi, piecesAfter: false, waste }
    }
  }
  if (best) {
    const [a, b] = splitRect(r, best.dir, best.at, kerf)
    if (best.piecesAfter) {
      const sub = build(b, ps, kerf)
      return sub && split(r, best.dir, best.at, leaf(a), sub)
    }
    const sub = build(a, ps, kerf)
    return sub && split(r, best.dir, best.at, sub, leaf(b))
  }

  // 3. Stack of separating cuts in one direction.
  const sv = separatingCuts(ps, 'v', kerf)
  const sh = separatingCuts(ps, 'h', kerf)
  const nv = sv.cuts.length
  const nh = sh.cuts.length
  if (nv === 0 && nh === 0) return null
  const dir: CutDirection = nv !== nh ? (nv > nh ? 'v' : 'h') : r.w > r.h ? 'v' : 'h'
  const { cuts, groups } = dir === 'v' ? sv : sh

  // Build the chain from the far end: node j covers [start of strip j, panel end).
  const panelFrom = (from: Len): Rect =>
    dir === 'v' ? { ...r, x: from, w: r.x + r.w - from } : { ...r, y: from, h: r.y + r.h - from }
  let tail = build(panelFrom(cuts[cuts.length - 1] + kerf), groups[cuts.length], kerf)
  for (let j = cuts.length - 1; j >= 0 && tail; j--) {
    const panel = panelFrom(j === 0 ? start(r, dir) : cuts[j - 1] + kerf)
    const [a] = splitRect(panel, dir, cuts[j], kerf)
    const head = build(a, groups[j], kerf)
    tail = head && split(panel, dir, cuts[j], head, tail)
  }
  return tail
}

/**
 * Build a guillotine cut tree whose root is `area` and whose leaves equal the
 * placements exactly. Returns null when the layout cannot be cut with
 * straight edge-to-edge cuts (pinwheels, gaps narrower than the kerf, pieces
 * outside `area` or overlapping).
 */
export function buildCutTree(placements: Placement[], area: Rect, kerf: Len): CutNode | null {
  for (const p of placements) {
    if (p.w <= 0 || p.h <= 0) return null
    if (p.x < area.x || p.y < area.y || p.x + p.w > area.x + area.w || p.y + p.h > area.y + area.h)
      return null
  }
  return build(area, placements, kerf)
}

/** Can the sheet's placements be cut with straight full-length cuts? */
export function isGuillotine(sheet: Sheet, settings: Settings): boolean {
  return buildCutTree(sheet.placements, usableRect(sheet, settings), settings.kerf) !== null
}

/** The sheet with its cut tree rebuilt from its placements (null if not guillotine). */
export function withRebuiltTree(sheet: Sheet, settings: Settings): Sheet {
  return { ...sheet, cutTree: buildCutTree(sheet.placements, usableRect(sheet, settings), settings.kerf) }
}
