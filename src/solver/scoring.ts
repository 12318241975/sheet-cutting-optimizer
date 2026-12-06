/**
 * Scoring: one weighted number per layout, plus the raw value of every term.
 *
 * Formula (w = settings.weights; every normalised term is in [0, 1]):
 *
 *   T     =   w.sheetsUsed     · S      S = min(1, minSheets ÷ sheetsUsed)
 *           + w.cutCount       · C      C = clamp(2 − cuts ÷ placed pieces, 0, 1)
 *           + w.grouping       · G
 *           + w.offcutQuality  · Q
 *           − w.offcutPosition · P
 *           − w.stopCut        · stopCuts ÷ cuts
 *           − w.plungeCut      · plungeCuts ÷ cuts
 *
 *   k     = TIE_BREAK_BAND · w.utilization ÷ (|w.sheetsUsed| + … + |w.plungeCut|)
 *           (k = 1 when w.utilization is 0: then the tie-breakers are all there is)
 *
 *   total = w.utilization · U  +  k · T  −  UNPLACED_PENALTY · unplaced pieces
 *
 * Why the scale k: the brief says utilization dominates and the other terms
 * only break ties between layouts that use material about equally. T can
 * swing by at most Σ|w| between two layouts, so k·T swings by at most
 * TIE_BREAK_BAND · w.utilization = one point (0.01) of utilization. Hence a
 * layout whose U is more than one point higher always has the higher total,
 * and within about a point the tie-breakers decide, in proportion to their
 * weights. The weights stay meaningful relative to each other; w.utilization
 * only scales the whole total. Because the ranking is just "higher total
 * wins", the total shown on the cards is consistent with the order.
 *
 * - U  placed piece area ÷ full area of the sheets used (edge trim included).
 *   This is the board actually consumed: a bigger sheet where a smaller one
 *   would do lowers U, so S (a sheet count) is only a tie-breaker.
 * - minSheets = ceil(area of every input piece ÷ area of the largest sheet),
 *   at least 1: a lower bound on the sheets any layout needs. The largest
 *   sheet comes from `stock` when given, else from the layout's own sheets.
 * - C is 1 at one cut per piece (or fewer) and 0 at two or more cuts per piece.
 * - G  share of "groupable" placed pieces (their size occurs at least twice
 *   among placed pieces) that have an identical neighbour: same piece id or
 *   same size (either orientation), at most kerf + 1 mm away, sharing at
 *   least half of the shorter facing edge. 1 when nothing is groupable.
 * - Q  largest single leftover rectangle ÷ total leftover area, over the
 *   whole layout (1 when there is no leftover). Leftovers are disjoint: the
 *   cut tree's empty panels, or for a non-guillotine sheet a disjoint
 *   decomposition of the free area (see `disjointFreeRects`).
 * - P  share of leftover area in panels that touch no edge of the usable area.
 * - Stop / plunge cuts enter as a share of all cuts so they stay in [0, 1];
 *   the breakdown still reports their raw counts.
 * - Unplaced pieces cost UNPLACED_PENALTY (1000) each, far more than every
 *   other term together, so a layout that places fewer pieces never outranks
 *   one that places more.
 *
 * `contributions` holds each term's points after scaling (they sum to total).
 */
import { sheetSegments, sheetStats } from '../cutTree'
import type { Layout, Piece, Rect, ScoreBreakdown, ScoreWeights, Settings, SheetStock } from '../types'

/** Total penalty per unplaced piece. */
export const UNPLACED_PENALTY = 1000
/**
 * Utilization difference (as a fraction, 0.01 = one percentage point) inside
 * which the tie-breakers may decide. Beyond it, higher utilization wins.
 */
export const TIE_BREAK_BAND = 0.01
/** Extra gap (0.1 mm) beyond the kerf that still counts as "adjacent" for grouping. */
export const ADJACENCY_TOLERANCE = 10

/** The weighted contribution of each term to the total (they sum to it). */
export interface ScoreContributions {
  utilization: number
  sheetsUsed: number
  cutCount: number
  grouping: number
  offcutQuality: number
  offcutPosition: number
  stopCuts: number
  plungeCuts: number
  unplaced: number
}

export interface ScoreDetails {
  breakdown: ScoreBreakdown
  contributions: ScoreContributions
  unplaced: number
  /** Lower bound on the sheets needed, used by the sheets term. */
  minSheets: number
}

export interface ScoreContext {
  /** Stock lines, for the sheet lower bound. Defaults to the layout's sheets. */
  stock?: SheetStock[]
}

/** Score a layout. `total` is higher for better layouts. */
export function scoreLayout(
  layout: Layout,
  pieces: Piece[],
  settings: Settings,
  context: ScoreContext = {},
): ScoreBreakdown {
  return scoreDetails(layout, pieces, settings, context).breakdown
}

/** Score a layout and report each term's weighted contribution. */
export function scoreDetails(
  layout: Layout,
  pieces: Piece[],
  settings: Settings,
  context: ScoreContext = {},
): ScoreDetails {
  const w = settings.weights
  let placedArea = 0
  let sheetArea = 0
  let cutCount = 0
  let placedCount = 0
  let largestLeft = 0
  let totalLeft = 0
  let interiorLeft = 0

  for (const sheet of layout.sheets) {
    const st = sheetStats(sheet, settings)
    placedArea += st.placedArea
    sheetArea += st.sheetArea
    cutCount += st.cutCount
    placedCount += sheet.placements.length
    const area = usable(sheet, settings)
    // With a tree the leftovers are disjoint panels; otherwise they are
    // overlapping maximal rects and need a disjoint decomposition.
    const panels: Rect[] = st.guillotine
      ? st.leftovers
      : disjointFreeRects(
          area,
          sheet.placements.map((p) => grow(p, settings.kerf, area)),
        )
    for (const r of panels) {
      const a = r.w * r.h
      if (a <= 0) continue
      totalLeft += a
      if (a > largestLeft) largestLeft = a
      if (!touchesEdge(r, area)) interiorLeft += a
    }
  }

  const { stop: stopCuts, plunge: plungeCuts } = countPartialCuts(layout, settings)

  const utilization = sheetArea > 0 ? placedArea / sheetArea : 0
  const sheetsUsed = layout.sheets.length
  const minSheets = sheetLowerBound(layout, pieces, context.stock)
  const sheetsScore = sheetsUsed > 0 ? Math.min(1, minSheets / sheetsUsed) : 0
  const cutScore = placedCount > 0 ? clamp01(2 - cutCount / placedCount) : 0
  const grouping = groupingShare(layout, settings.kerf)
  const offcutQuality = totalLeft > 0 ? largestLeft / totalLeft : 1
  const offcutPosition = totalLeft > 0 ? interiorLeft / totalLeft : 0
  const unplaced = layout.unplaced.length

  const k = tieBreakScale(w)
  const perCut = (n: number) => (n > 0 ? Math.min(1, n / Math.max(1, cutCount)) : 0)
  const contributions: ScoreContributions = {
    utilization: w.utilization * utilization,
    sheetsUsed: k * w.sheetsUsed * sheetsScore,
    cutCount: k * w.cutCount * cutScore,
    grouping: k * w.grouping * grouping,
    offcutQuality: k * w.offcutQuality * offcutQuality,
    offcutPosition: -k * w.offcutPosition * offcutPosition,
    stopCuts: -k * w.stopCut * perCut(stopCuts),
    plungeCuts: -k * w.plungeCut * perCut(plungeCuts),
    unplaced: -UNPLACED_PENALTY * unplaced,
  }
  const total = Object.values(contributions).reduce((a, b) => a + b, 0)
  return {
    breakdown: {
      total,
      utilization,
      sheetsUsed,
      cutCount,
      grouping,
      offcutQuality,
      offcutPosition,
      stopCuts,
      plungeCuts,
    },
    contributions,
    unplaced,
    minSheets,
  }
}

/**
 * Scale applied to the tie-breaker terms so that together they can move the
 * total by at most TIE_BREAK_BAND · w.utilization (see the formula above).
 * 1 when utilization has no weight (the tie-breakers are then the score), 0
 * when every tie-breaker weight is 0.
 */
export function tieBreakScale(w: ScoreWeights): number {
  const swing =
    Math.abs(w.sheetsUsed) +
    Math.abs(w.cutCount) +
    Math.abs(w.grouping) +
    Math.abs(w.offcutQuality) +
    Math.abs(w.offcutPosition) +
    Math.abs(w.stopCut) +
    Math.abs(w.plungeCut)
  if (swing <= 0) return 0
  if (w.utilization <= 0) return 1
  return (TIE_BREAK_BAND * w.utilization) / swing
}

/**
 * Stop and plunge cuts of a layout, from the same segments the cutting
 * sheets draw (`sheetSegments`): 0 for every guillotine sheet.
 */
export function countPartialCuts(layout: Layout, settings: Settings): { stop: number; plunge: number } {
  let stop = 0
  let plunge = 0
  for (const sheet of layout.sheets) {
    if (sheet.placements.length === 0) continue
    const s = sheetSegments(sheet, settings)
    stop += s.stop
    plunge += s.plunge
  }
  return { stop, plunge }
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))

function usable(sheet: { w: number; h: number }, settings: Settings): Rect {
  const t = settings.edgeTrim
  return { x: t, y: t, w: Math.max(0, sheet.w - 2 * t), h: Math.max(0, sheet.h - 2 * t) }
}

/** A piece grown by one kerf on every side, clipped to the usable area. */
function grow(p: Rect, kerf: number, area: Rect): Rect {
  const x = Math.max(area.x, p.x - kerf)
  const y = Math.max(area.y, p.y - kerf)
  const x2 = Math.min(area.x + area.w, p.x + p.w + kerf)
  const y2 = Math.min(area.y + area.h, p.y + p.h + kerf)
  return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) }
}

function touchesEdge(r: Rect, area: Rect): boolean {
  return r.x <= area.x || r.y <= area.y || r.x + r.w >= area.x + area.w || r.y + r.h >= area.y + area.h
}

function sheetLowerBound(layout: Layout, pieces: Piece[], stock?: SheetStock[]): number {
  const sizes = stock && stock.length > 0 ? stock : layout.sheets
  const largest = Math.max(0, ...sizes.map((s) => s.w * s.h))
  const need = pieces.reduce((a, p) => a + p.w * p.h * p.quantity, 0)
  return largest > 0 ? Math.max(1, Math.ceil(need / largest)) : 1
}

/**
 * A disjoint set of rectangles covering `area` minus `obstacles`: compress
 * the coordinates into a grid, mark occupied cells, then greedily merge free
 * cells row-major (extend right, then down while the whole row span is free).
 */
export function disjointFreeRects(area: Rect, obstacles: Rect[]): Rect[] {
  if (area.w <= 0 || area.h <= 0) return []
  const xsSet = new Set([area.x, area.x + area.w])
  const ysSet = new Set([area.y, area.y + area.h])
  const inside = obstacles.filter((o) => o.w > 0 && o.h > 0)
  for (const o of inside) {
    xsSet.add(Math.max(area.x, Math.min(area.x + area.w, o.x)))
    xsSet.add(Math.max(area.x, Math.min(area.x + area.w, o.x + o.w)))
    ysSet.add(Math.max(area.y, Math.min(area.y + area.h, o.y)))
    ysSet.add(Math.max(area.y, Math.min(area.y + area.h, o.y + o.h)))
  }
  const xs = [...xsSet].sort((a, b) => a - b)
  const ys = [...ysSet].sort((a, b) => a - b)
  const nx = xs.length - 1
  const ny = ys.length - 1
  const used = new Uint8Array(nx * ny)
  const idx = (arr: number[], v: number) => {
    let lo = 0
    let hi = arr.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (arr[mid] < v) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  for (const o of inside) {
    const x0 = idx(xs, Math.max(area.x, o.x))
    const x1 = idx(xs, Math.min(area.x + area.w, o.x + o.w))
    const y0 = idx(ys, Math.max(area.y, o.y))
    const y1 = idx(ys, Math.min(area.y + area.h, o.y + o.h))
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) used[j * nx + i] = 1
  }
  const out: Rect[] = []
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (used[j * nx + i]) continue
      let i2 = i
      while (i2 + 1 < nx && !used[j * nx + i2 + 1]) i2++
      let j2 = j
      outer: while (j2 + 1 < ny) {
        for (let k = i; k <= i2; k++) if (used[(j2 + 1) * nx + k]) break outer
        j2++
      }
      for (let jj = j; jj <= j2; jj++) for (let k = i; k <= i2; k++) used[jj * nx + k] = 1
      out.push({ x: xs[i], y: ys[j], w: xs[i2 + 1] - xs[i], h: ys[j2 + 1] - ys[j] })
    }
  }
  return out
}

/** Share of groupable placed pieces that sit next to an identical piece. */
function groupingShare(layout: Layout, kerf: number): number {
  const sizeKey = (p: Rect) => `${Math.min(p.w, p.h)}x${Math.max(p.w, p.h)}`
  const sizeCount = new Map<string, number>()
  for (const s of layout.sheets)
    for (const p of s.placements) {
      const k = sizeKey(p)
      sizeCount.set(k, (sizeCount.get(k) ?? 0) + 1)
    }
  const gap = kerf + ADJACENCY_TOLERANCE
  let groupable = 0
  let grouped = 0
  for (const s of layout.sheets) {
    const ps = s.placements
    const keys = ps.map(sizeKey)
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i]
      // Same piece id implies same size, so the size class covers both rules.
      if ((sizeCount.get(keys[i]) ?? 0) < 2) continue
      groupable++
      for (let j = 0; j < ps.length; j++) {
        if (i === j) continue
        const b = ps[j]
        if (keys[j] !== keys[i]) continue
        if (adjacent(a, b, gap)) {
          grouped++
          break
        }
      }
    }
  }
  return groupable > 0 ? grouped / groupable : 1
}

/** Facing edges at most `gap` apart and overlapping by half the shorter edge. */
function adjacent(a: Rect, b: Rect, gap: number): boolean {
  const gx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w))
  const gy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h))
  if (gx >= 0 && gx <= gap) {
    const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
    if (overlap > 0 && overlap * 2 >= Math.min(a.h, b.h)) return true
  }
  if (gy >= 0 && gy <= gap) {
    const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
    if (overlap > 0 && overlap * 2 >= Math.min(a.w, b.w)) return true
  }
  return false
}
