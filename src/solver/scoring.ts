/**
 * Scoring: one weighted number per layout, plus the raw value of every term.
 *
 * Formula (w = settings.weights; every normalised term is in [0, 1]):
 *
 *   total =   w.utilization  · U
 *           + w.sheetsUsed   · S        S = min(1, minSheets ÷ sheetsUsed)
 *           + w.cutCount     · C        C = clamp(2 − cuts ÷ placed pieces, 0, 1)
 *           + w.grouping     · G
 *           + w.offcutQuality· Q
 *           − w.offcutPosition · P
 *           − w.stopCut   · stopCuts
 *           − w.plungeCut · plungeCuts
 *           − UNPLACED_PENALTY · unplaced pieces
 *
 * - U  placed piece area ÷ full area of the sheets used (edge trim included).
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
 * - Unplaced pieces cost UNPLACED_PENALTY (1000) each, far more than every
 *   other term together, so a layout that places fewer pieces never outranks
 *   one that places more.
 *
 * Utilization dominates: with the default weights the tie-breakers together
 * move the total by at most 0.3, while one sheet more or less moves U by
 * far more; between layouts on the same sheets (equal U) they decide.
 */
import { sheetStats } from '../cutTree'
import type { Layout, Piece, Rect, ScoreBreakdown, Settings, SheetStock } from '../types'

/** Total penalty per unplaced piece. */
export const UNPLACED_PENALTY = 1000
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
  let stopCuts = 0
  let plungeCuts = 0

  for (const sheet of layout.sheets) {
    const st = sheetStats(sheet, settings)
    placedArea += st.placedArea
    sheetArea += st.sheetArea
    cutCount += st.cutCount
    placedCount += sheet.placements.length
    const partial = countPartialCuts()
    stopCuts += partial.stop
    plungeCuts += partial.plunge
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

  const utilization = sheetArea > 0 ? placedArea / sheetArea : 0
  const sheetsUsed = layout.sheets.length
  const minSheets = sheetLowerBound(layout, pieces, context.stock)
  const sheetsScore = sheetsUsed > 0 ? Math.min(1, minSheets / sheetsUsed) : 0
  const cutScore = placedCount > 0 ? clamp01(2 - cutCount / placedCount) : 0
  const grouping = groupingShare(layout, settings.kerf)
  const offcutQuality = totalLeft > 0 ? largestLeft / totalLeft : 1
  const offcutPosition = totalLeft > 0 ? interiorLeft / totalLeft : 0
  const unplaced = layout.unplaced.length

  const contributions: ScoreContributions = {
    utilization: w.utilization * utilization,
    sheetsUsed: w.sheetsUsed * sheetsScore,
    cutCount: w.cutCount * cutScore,
    grouping: w.grouping * grouping,
    offcutQuality: w.offcutQuality * offcutQuality,
    offcutPosition: -w.offcutPosition * offcutPosition,
    stopCuts: -w.stopCut * stopCuts,
    plungeCuts: -w.plungeCut * plungeCuts,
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
 * Stop and plunge cuts of a sheet. Always 0 for now: every layout is
 * guillotine. Hook for the partial-cuts step, which derives cut segments
 * from placements.
 */
function countPartialCuts(): { stop: number; plunge: number } {
  return { stop: 0, plunge: 0 }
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
