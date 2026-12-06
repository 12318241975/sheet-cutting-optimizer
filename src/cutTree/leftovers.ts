/**
 * Leftover panels (offcuts) of a sheet, and per-sheet stats.
 */
import type { CutNode, Len, Rect, Settings, Sheet } from '../types'
import { buildCutTree, usableRect } from './checker'
import { countCuts } from './cutList'
import { sheetSegments } from './segments'

export type Offcut = Rect & {
  /** Smaller than settings.minOffcut in both orientations. */
  scrap: boolean
  /** Touches the border of the usable area (sheet minus edge trim). */
  touchesEdge: boolean
}

export interface SheetStats {
  placedArea: number
  /** Full sheet area, edge trim included. */
  sheetArea: number
  /** placedArea ÷ sheetArea, 0–1. */
  utilization: number
  cutCount: number
  leftovers: Offcut[]
  /** False when no guillotine cut tree exists for the placements. */
  guillotine: boolean
}

/** Is a w × h leftover too small to keep, in either orientation? */
export function isScrap(w: Len, h: Len, min: { w: Len; h: Len }): boolean {
  return !((w >= min.w && h >= min.h) || (w >= min.h && h >= min.w))
}

/** Empty panels of a tree. A subtree without any piece becomes one panel (pointless cuts merged). */
function treeLeftovers(tree: CutNode): Rect[] {
  const out: Rect[] = []
  const hasPiece = (n: CutNode): boolean =>
    n.kind === 'leaf' ? n.placementUid !== undefined : hasPiece(n.children[0]) || hasPiece(n.children[1])
  const go = (n: CutNode) => {
    if (!hasPiece(n)) {
      if (n.w > 0 && n.h > 0) out.push({ x: n.x, y: n.y, w: n.w, h: n.h })
      return
    }
    if (n.kind === 'split') {
      go(n.children[0])
      go(n.children[1])
    }
  }
  go(tree)
  return out
}

const contains = (a: Rect, b: Rect) =>
  b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h

/** Maximal free rectangles of `area` minus `obstacles` (they may overlap each other). */
export function maximalFreeRects(area: Rect, obstacles: Rect[]): Rect[] {
  let free: Rect[] = area.w > 0 && area.h > 0 ? [area] : []
  for (const o of obstacles) {
    const next: Rect[] = []
    for (const f of free) {
      if (o.x >= f.x + f.w || o.x + o.w <= f.x || o.y >= f.y + f.h || o.y + o.h <= f.y) {
        next.push(f)
        continue
      }
      if (o.x > f.x) next.push({ ...f, w: o.x - f.x })
      if (o.x + o.w < f.x + f.w) next.push({ ...f, x: o.x + o.w, w: f.x + f.w - o.x - o.w })
      if (o.y > f.y) next.push({ ...f, h: o.y - f.y })
      if (o.y + o.h < f.y + f.h) next.push({ ...f, y: o.y + o.h, h: f.y + f.h - o.y - o.h })
    }
    free = next.filter(
      (r, i) => !next.some((q, j) => j !== i && contains(q, r) && (!contains(r, q) || j < i)),
    )
  }
  return free
}

/**
 * Leftover panels of a sheet. With a cut tree: its empty panels (disjoint).
 * Without: maximal free rectangles of the usable area, keeping one kerf away
 * from every piece (these may overlap).
 */
export function leftovers(sheet: Sheet, settings: Settings): Offcut[] {
  const area = usableRect(sheet, settings)
  const k = settings.kerf
  const rects = sheet.cutTree
    ? treeLeftovers(sheet.cutTree)
    : maximalFreeRects(
        area,
        sheet.placements.map((p) => {
          const x = Math.max(area.x, p.x - k)
          const y = Math.max(area.y, p.y - k)
          const x2 = Math.min(area.x + area.w, p.x + p.w + k)
          const y2 = Math.min(area.y + area.h, p.y + p.h + k)
          return { x, y, w: x2 - x, h: y2 - y }
        }),
      )
  return rects.map((r) => ({
    ...r,
    scrap: isScrap(r.w, r.h, settings.minOffcut),
    touchesEdge:
      r.x === area.x || r.y === area.y || r.x + r.w === area.x + area.w || r.y + r.h === area.y + area.h,
  }))
}

/** Largest single leftover rectangle (scrap included), or null when none. */
export function largestFreeRect(sheet: Sheet, settings: Settings): Rect | null {
  let best: Rect | null = null
  for (const o of leftovers(sheet, settings))
    if (!best || o.w * o.h > best.w * best.h) best = { x: o.x, y: o.y, w: o.w, h: o.h }
  return best
}

/** Leftovers worth keeping (not scrap), largest first. */
export function usableOffcuts(sheet: Sheet, settings: Settings): Offcut[] {
  return leftovers(sheet, settings)
    .filter((o) => !o.scrap)
    .sort((a, b) => b.w * b.h - a.w * a.h)
}

/**
 * Stats of one sheet. Uses the sheet's cut tree, or rebuilds one from the
 * placements. If none exists, cutCount counts the derived partial-cut
 * segments (see `sheetSegments`).
 */
export function sheetStats(sheet: Sheet, settings: Settings): SheetStats {
  const tree = sheet.cutTree ?? buildCutTree(sheet.placements, usableRect(sheet, settings), settings.kerf)
  const placedArea = sheet.placements.reduce((s, p) => s + p.w * p.h, 0)
  const sheetArea = sheet.w * sheet.h
  return {
    placedArea,
    sheetArea,
    utilization: sheetArea > 0 ? placedArea / sheetArea : 0,
    cutCount: tree ? countCuts(tree) : sheetSegments(sheet, settings).segments.length,
    leftovers: leftovers({ ...sheet, cutTree: tree }, settings),
    guillotine: tree !== null,
  }
}
