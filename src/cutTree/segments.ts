/**
 * Cut segments of any sheet, with or without a guillotine cut tree.
 *
 * With a tree (the sheet's own, or one rebuilt from the placements) every
 * cut is a 'full' segment of the tree, in the tree's cutting order.
 *
 * Without one (partial cuts), the cuts are derived from the piece edges:
 * 1. Every piece edge that is not on the usable area's border needs a cut
 *    line: the left / top edge at `p.x - kerf` / `p.y - kerf`, the right /
 *    bottom edge at `p.x + p.w` / `p.y + p.h` (the kerf convention of the cut
 *    tree, so a shared edge of two pieces one kerf apart is one line).
 * 2. Each line is extended along its direction, through leftover material,
 *    until its kerf band would enter a piece or it reaches the border. It
 *    then ends on the cut line of that piece's facing edge. Collinear edges
 *    in the same free run thus merge into one maximal segment.
 * 3. Cutting order and type, greedily: an end of a segment is anchored when
 *    it lies on the border or on a cut already made (within one kerf). Each
 *    step makes the best remaining segment: one with both ends anchored
 *    ('full', it runs edge to edge of the material it splits); else one with
 *    one end anchored ('stop', drawn from the anchored end to where the blade
 *    stops), preferring stops at least `minStopCut` long, then the one that
 *    anchors the most other segment ends, then the longest; else a segment
 *    with no end anchored ('plunge'). Full cuts thus come first wherever
 *    possible, and each stop cut comes after the cuts it depends on.
 *
 * Pure: no UI imports.
 */
import type {
  CutDirection,
  CutSegment,
  CutType,
  Layout,
  Len,
  Placement,
  Rect,
  Settings,
  Sheet,
} from '../types'
import { buildCutTree, usableRect } from './checker'
import { buildCutList } from './cutList'

export type SegmentSettings = Pick<Settings, 'kerf' | 'edgeTrim' | 'minStopCut'>

/** The cuts of one sheet and what they need. */
export interface SheetSegments {
  /** In cutting order (`order` 1-based). */
  segments: CutSegment[]
  /** A guillotine cut tree exists (every segment is 'full'). */
  guillotine: boolean
  stop: number
  plunge: number
  /** Stop cuts shorter than `minStopCut` (not allowed). */
  shortStops: number
}

interface Line {
  dir: CutDirection
  at: Len
  /** Extent along the line (y for 'v', x for 'h'). */
  lo: Len
  hi: Len
}

/** Along / across accessors: a 'v' line runs along y and sits at an x. */
const acrossStart = (r: Rect, d: CutDirection) => (d === 'v' ? r.x : r.y)
const acrossSize = (r: Rect, d: CutDirection) => (d === 'v' ? r.w : r.h)
const alongStart = (r: Rect, d: CutDirection) => (d === 'v' ? r.y : r.x)
const alongSize = (r: Rect, d: CutDirection) => (d === 'v' ? r.h : r.w)

/** Does a piece cross the kerf band [at, at + kerf) of a line (the line itself when kerf is 0)? */
function crosses(p: Rect, d: CutDirection, at: Len, kerf: Len): boolean {
  const s = acrossStart(p, d)
  const e = s + acrossSize(p, d)
  return kerf > 0 ? s < at + kerf && at < e : s < at && at < e
}

/** Extend the edge interval [lo0, hi0] of a line until it meets a piece or the border. */
function extend(d: CutDirection, at: Len, lo0: Len, hi0: Len, ps: Placement[], area: Rect, kerf: Len): Line {
  let lo = alongStart(area, d)
  let hi = lo + alongSize(area, d)
  for (const q of ps) {
    if (!crosses(q, d, at, kerf)) continue
    const qs = alongStart(q, d)
    const qe = qs + alongSize(q, d)
    // Ends on the cut line of q's facing edge: its far edge before, its near cut line after.
    if (qe <= lo0) lo = Math.max(lo, Math.min(qe, lo0))
    else if (qs >= hi0) hi = Math.min(hi, Math.max(qs - kerf, hi0))
    // Otherwise q overlaps the edge itself (an invalid layout): ignore it.
  }
  return { dir: d, at, lo, hi }
}

/** Cut lines along the piece edges, extended and merged. */
function cutLines(ps: Placement[], area: Rect, kerf: Len): Line[] {
  const lines = new Map<string, Line>()
  const add = (d: CutDirection, at: Len, lo0: Len, hi0: Len) => {
    const l = extend(d, at, lo0, hi0, ps, area, kerf)
    const k = `${l.dir}:${l.at}:${l.lo}:${l.hi}`
    if (!lines.has(k)) lines.set(k, l)
  }
  for (const p of ps) {
    for (const d of ['v', 'h'] as const) {
      const s = acrossStart(p, d)
      const e = s + acrossSize(p, d)
      const lo = alongStart(p, d)
      const hi = lo + alongSize(p, d)
      const aStart = acrossStart(area, d)
      const aEnd = aStart + acrossSize(area, d)
      if (s - kerf > aStart) add(d, s - kerf, lo, hi)
      if (e < aEnd) add(d, e, lo, hi)
    }
  }
  return [...lines.values()]
}

/** Does the end of line `a` at `e` (along a) lie on the perpendicular line `b` (within a kerf)? */
function endOn(a: Line, e: Len, b: Line, kerf: Len): boolean {
  return b.dir !== a.dir && Math.abs(e - b.at) <= kerf && a.at >= b.lo - kerf && a.at <= b.hi + kerf
}

/**
 * Derive typed cut segments from bare placements (see the module comment).
 * Use for sheets without a guillotine cut tree.
 */
export function deriveSegments(ps: Placement[], area: Rect, kerf: Len, minStopCut: Len = 0): CutSegment[] {
  const lines = cutLines(ps, area, kerf)
  const n = lines.length
  // anchored[i][0] = the lo end, [1] = the hi end.
  const anchored = lines.map((l) => {
    const lo = alongStart(area, l.dir)
    const hi = lo + alongSize(area, l.dir)
    return [l.lo <= lo, l.hi >= hi]
  })
  // dependents[j]: the line ends that lie on line j.
  const dependents: [number, 0 | 1][][] = lines.map(() => [])
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i === j) continue
      if (!anchored[i][0] && endOn(lines[i], lines[i].lo, lines[j], kerf)) dependents[j].push([i, 0])
      if (!anchored[i][1] && endOn(lines[i], lines[i].hi, lines[j], kerf)) dependents[j].push([i, 1])
    }

  const made = new Array<boolean>(n).fill(false)
  const out: CutSegment[] = []
  const len = (l: Line) => l.hi - l.lo
  const typeOf = (i: number): CutType => {
    const a = Number(anchored[i][0]) + Number(anchored[i][1])
    return a === 2 ? 'full' : a === 1 ? 'stop' : 'plunge'
  }
  // Lower is better: full, stop (long enough), plunge, short stop.
  const rank = (i: number) => {
    const t = typeOf(i)
    if (t === 'full') return 0
    if (t === 'plunge') return 2
    return len(lines[i]) >= minStopCut ? 1 : 3
  }
  const unlocks = (j: number) => dependents[j].filter(([i, k]) => !made[i] && !anchored[i][k]).length
  const before = (i: number, j: number): boolean => {
    const a = lines[i]
    const b = lines[j]
    return (
      (rank(i) - rank(j) ||
        unlocks(j) - unlocks(i) ||
        len(b) - len(a) ||
        (a.dir === b.dir ? 0 : a.dir === 'h' ? -1 : 1) ||
        a.at - b.at ||
        a.lo - b.lo) < 0
    )
  }

  for (let step = 0; step < n; step++) {
    let best = -1
    for (let i = 0; i < n; i++) if (!made[i] && (best < 0 || before(i, best))) best = i
    const l = lines[best]
    const type = typeOf(best)
    // A stop cut runs from its anchored end to where the blade stops.
    const reverse = type === 'stop' && anchored[best][1]
    const [from, to] = reverse ? [l.hi, l.lo] : [l.lo, l.hi]
    out.push(
      l.dir === 'v'
        ? { order: step + 1, dir: 'v', type, level: 1, x1: l.at, y1: from, x2: l.at, y2: to }
        : { order: step + 1, dir: 'h', type, level: 1, x1: from, y1: l.at, x2: to, y2: l.at },
    )
    made[best] = true
    for (const [i, k] of dependents[best]) anchored[i][k] = true
  }
  return out
}

/** Length of a segment. */
export const segmentLength = (s: CutSegment): Len => Math.abs(s.x2 - s.x1) + Math.abs(s.y2 - s.y1)

const cache = new WeakMap<Sheet, { key: string; value: SheetSegments }>()

/**
 * The cuts of a sheet: the tree's full cuts when a guillotine tree exists
 * (the sheet's own or rebuilt), else the derived partial-cut segments.
 * Cached per sheet object and settings.
 */
export function sheetSegments(sheet: Sheet, settings: SegmentSettings): SheetSegments {
  const key = `${settings.kerf}|${settings.edgeTrim}|${settings.minStopCut}`
  const hit = cache.get(sheet)
  if (hit && hit.key === key) return hit.value
  const area = usableRect(sheet, settings)
  const tree = sheet.cutTree ?? buildCutTree(sheet.placements, area, settings.kerf)
  let value: SheetSegments
  if (tree) value = { segments: buildCutList(tree), guillotine: true, stop: 0, plunge: 0, shortStops: 0 }
  else {
    const segments = deriveSegments(sheet.placements, area, settings.kerf, settings.minStopCut)
    let stop = 0
    let plunge = 0
    let shortStops = 0
    for (const s of segments) {
      if (s.type === 'stop') {
        stop++
        if (segmentLength(s) < settings.minStopCut) shortStops++
      } else if (s.type === 'plunge') plunge++
    }
    value = { segments, guillotine: false, stop, plunge, shortStops }
  }
  cache.set(sheet, { key, value })
  return value
}

/**
 * Can the layout be cut at the settings' partial-cuts level? Off: every
 * sheet with pieces is guillotine. Stop cuts: no plunge cuts. Any: plunge
 * cuts too. Stop cuts shorter than `minStopCut` are never allowed.
 */
export function fitsPartialLevel(layout: Layout, settings: Settings): boolean {
  for (const sheet of layout.sheets) {
    if (sheet.placements.length === 0) continue
    const s = sheetSegments(sheet, settings)
    if (s.guillotine) continue
    if (settings.partialCuts === 'off') return false
    if (s.shortStops > 0) return false
    if (settings.partialCuts === 'stop' && s.plunge > 0) return false
  }
  return true
}
