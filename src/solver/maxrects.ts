/**
 * MaxRects packer, Best Short Side Fit (brief, Solver → Partial cuts).
 *
 * Free rectangle packing, used only when partial cuts are allowed: the result
 * is not necessarily guillotine-cuttable. Keeps a list of maximal free
 * rectangles (they may overlap). Each item, in sort order, goes into the free
 * rectangle and orientation whose shorter leftover side is smallest (ties:
 * longer leftover side, then topmost, leftmost, unrotated). Every free
 * rectangle the piece overlaps is split into up to four maximal pieces, and
 * rectangles contained in another are pruned.
 *
 * Kerf: each piece is inflated by the kerf on its right and bottom, and the
 * packing space is the usable area grown by one kerf on its right and bottom.
 * So pieces are always at least one kerf apart, yet a piece may touch the
 * usable area's far edge without a kerf after it.
 *
 * The sheet's cut tree is rebuilt from the placements; it is null when the
 * packing is not guillotine-cuttable.
 */
import { buildCutTree } from '../cutTree'
import type { Packer, Placement, Rect } from '../types'
import { packSheets, place, type FillSheet, type SheetFill } from './common'
import { withBlockGrouping } from './grouping'

const contains = (a: Rect, b: Rect) =>
  b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h

const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

export const fillMaxRects: FillSheet = (area, items, settings): SheetFill => {
  const kerf = settings.kerf
  if (area.w <= 0 || area.h <= 0 || items.length === 0) return { placements: [], cutTree: null }

  // Packing space in local coordinates, grown by one kerf on the far edges.
  let free: Rect[] = [{ x: 0, y: 0, w: area.w + kerf, h: area.h + kerf }]
  const placements: Placement[] = []
  // Free space only shrinks, so an item size that failed once fails again.
  const failed = new Set<string>()
  // Shortest inflated side over all items: free rects narrower than this are useless.
  const minSide = Math.min(...items.map((i) => Math.min(i.w, i.h))) + kerf

  for (const item of items) {
    const key = `${item.w}x${item.h}${item.canRotate ? 'r' : ''}`
    if (failed.has(key)) continue

    let best: { f: Rect; rot: boolean; short: number; long: number } | null = null
    for (const f of free) {
      for (let o = 0; o < 2; o++) {
        const rot = o === 1
        if (rot && (!item.canRotate || item.w === item.h)) continue
        const iw = (rot ? item.h : item.w) + kerf
        const ih = (rot ? item.w : item.h) + kerf
        if (iw > f.w || ih > f.h) continue
        const dw = f.w - iw
        const dh = f.h - ih
        const short = Math.min(dw, dh)
        const long = Math.max(dw, dh)
        if (
          !best ||
          short < best.short ||
          (short === best.short &&
            (long < best.long ||
              (long === best.long && (f.y < best.f.y || (f.y === best.f.y && f.x < best.f.x)))))
        )
          best = { f, rot, short, long }
      }
    }
    if (!best) {
      failed.add(key)
      continue
    }

    const { f, rot } = best
    placements.push(place(item, area.x + f.x, area.y + f.y, rot))
    const used: Rect = {
      x: f.x,
      y: f.y,
      w: (rot ? item.h : item.w) + kerf,
      h: (rot ? item.w : item.h) + kerf,
    }

    // Split every free rect the piece overlaps into its maximal remainders.
    const kept: Rect[] = []
    const added: Rect[] = []
    const add = (r: Rect) => {
      if (r.w >= minSide && r.h >= minSide) added.push(r)
    }
    for (const r of free) {
      if (!intersects(r, used)) {
        kept.push(r)
        continue
      }
      if (used.x > r.x) add({ x: r.x, y: r.y, w: used.x - r.x, h: r.h })
      if (used.x + used.w < r.x + r.w)
        add({ x: used.x + used.w, y: r.y, w: r.x + r.w - used.x - used.w, h: r.h })
      if (used.y > r.y) add({ x: r.x, y: r.y, w: r.w, h: used.y - r.y })
      if (used.y + used.h < r.y + r.h)
        add({ x: r.x, y: used.y + used.h, w: r.w, h: r.y + r.h - used.y - used.h })
    }
    // Prune: a new rect inside a kept one or another new one goes (equal
    // duplicates keep the first). Kept rects cannot lie inside a new one,
    // because each new rect lies inside an old free rect and the old list
    // was already pruned.
    const pruned = added.filter(
      (r, i) =>
        !kept.some((k) => contains(k, r)) &&
        !added.some((o, j) => j !== i && contains(o, r) && (!contains(r, o) || j < i)),
    )
    free = kept.concat(pruned)
  }

  if (placements.length === 0) return { placements, cutTree: null }
  return { placements, cutTree: buildCutTree(placements, area, kerf) }
}

export const maxRectsPacker: Packer = {
  id: 'maxrects',
  pack: (pieces, stock, settings) =>
    packSheets(
      'maxrects',
      pieces,
      stock,
      settings,
      settings.blockGrouping ? withBlockGrouping(fillMaxRects) : fillMaxRects,
    ),
}
