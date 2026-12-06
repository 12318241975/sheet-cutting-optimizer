/**
 * Skyline packer (brief, Solver → Partial cuts).
 *
 * Free rectangle packing, used only when partial cuts are allowed: the result
 * is not necessarily guillotine-cuttable. The sheet is filled from its top
 * edge down (y grows downwards). The skyline is the lower boundary of the
 * filled region, a list of horizontal segments. Each item, in sort order,
 * rests on the skyline where a rule scores best:
 * - bottom-left: the piece's lower edge ends highest up (smallest y + h),
 *   then leftmost;
 * - min-waste: the least area trapped under the piece, then as bottom-left.
 * Space trapped under a piece is lost. Each sheet is filled with both rules;
 * the fill with more placed area wins (ties: guillotine-cuttable, then
 * bottom-left).
 *
 * Kerf: each piece is inflated by the kerf on its right and bottom, and the
 * packing space is the usable area grown by one kerf on its right and bottom,
 * so a piece may touch the far edge without a kerf after it.
 *
 * The sheet's cut tree is rebuilt from the placements; it is null when the
 * packing is not guillotine-cuttable.
 */
import { buildCutTree } from '../cutTree'
import type { Packer, Placement, Rect, Settings } from '../types'
import { packSheets, place, type FillSheet, type Item, type SheetFill } from './common'
import { withBlockGrouping } from './grouping'

export type SkylineRule = 'bottom-left' | 'min-waste'

/** A skyline segment [x, x + w) whose free space starts at y (local coordinates). */
interface Seg {
  x: number
  y: number
  w: number
}

interface Fit {
  i: number
  rot: boolean
  y: number
  waste: number
}

function fillWithRule(area: Rect, items: Item[], settings: Settings, rule: SkylineRule): Placement[] {
  const kerf = settings.kerf
  const W = area.w + kerf
  const H = area.h + kerf
  const sky: Seg[] = [{ x: 0, y: 0, w: W }]
  const placements: Placement[] = []
  const failed = new Set<string>()

  /** Resting y of a piece of width iw starting at segment i, or null if it overruns the right edge. */
  const restAt = (i: number, iw: number): { y: number; waste: number } | null => {
    const x0 = sky[i].x
    if (x0 + iw > W) return null
    let y = 0
    for (let j = i; j < sky.length && sky[j].x < x0 + iw; j++) y = Math.max(y, sky[j].y)
    let waste = 0
    if (rule === 'min-waste') {
      for (let j = i; j < sky.length && sky[j].x < x0 + iw; j++) {
        const right = Math.min(sky[j].x + sky[j].w, x0 + iw)
        waste += (y - sky[j].y) * (right - sky[j].x)
      }
    }
    return { y, waste }
  }

  const better = (a: Fit, ih: number, b: Fit, bh: number): boolean => {
    if (rule === 'min-waste' && a.waste !== b.waste) return a.waste < b.waste
    const ea = a.y + ih
    const eb = b.y + bh
    if (ea !== eb) return ea < eb
    return sky[a.i].x < sky[b.i].x
  }

  for (const item of items) {
    const key = `${item.w}x${item.h}${item.canRotate ? 'r' : ''}`
    if (failed.has(key)) continue
    let best: Fit | null = null
    let bestH = 0
    for (let i = 0; i < sky.length; i++) {
      for (let o = 0; o < 2; o++) {
        const rot = o === 1
        if (rot && (!item.canRotate || item.w === item.h)) continue
        const iw = (rot ? item.h : item.w) + kerf
        const ih = (rot ? item.w : item.h) + kerf
        const r = restAt(i, iw)
        if (!r || r.y + ih > H) continue
        const fit: Fit = { i, rot, y: r.y, waste: r.waste }
        if (!best || better(fit, ih, best, bestH)) {
          best = fit
          bestH = ih
        }
      }
    }
    if (!best) {
      failed.add(key)
      continue
    }

    const x = sky[best.i].x
    placements.push(place(item, area.x + x, area.y + best.y, best.rot))
    const iw = (best.rot ? item.h : item.w) + kerf

    // Raise the skyline under the piece: replace the covered span with one segment.
    const end = x + iw
    let j = best.i
    while (j < sky.length && sky[j].x + sky[j].w <= end) j++
    if (j < sky.length && sky[j].x < end) {
      sky[j] = { x: end, y: sky[j].y, w: sky[j].x + sky[j].w - end }
    }
    sky.splice(best.i, j - best.i, { x, y: best.y + bestH, w: iw })
    // Merge neighbours at the same height.
    for (let k = sky.length - 1; k > 0; k--) {
      if (sky[k - 1].y === sky[k].y) {
        sky[k - 1] = { x: sky[k - 1].x, y: sky[k - 1].y, w: sky[k - 1].w + sky[k].w }
        sky.splice(k, 1)
      }
    }
  }
  return placements
}

const placedArea = (ps: Placement[]) => ps.reduce((a, p) => a + p.w * p.h, 0)

export const fillSkyline: FillSheet = (area, items, settings): SheetFill => {
  if (area.w <= 0 || area.h <= 0 || items.length === 0) return { placements: [], cutTree: null }
  let best: SheetFill | null = null
  for (const rule of ['bottom-left', 'min-waste'] as const) {
    const placements = fillWithRule(area, items, settings, rule)
    if (best && placedArea(placements) < placedArea(best.placements)) continue
    if (best && placedArea(placements) === placedArea(best.placements) && best.cutTree) continue
    const cutTree = placements.length ? buildCutTree(placements, area, settings.kerf) : null
    if (best && placedArea(placements) === placedArea(best.placements) && !cutTree) continue
    best = { placements, cutTree }
  }
  return best!
}

export const skylinePacker: Packer = {
  id: 'skyline',
  pack: (pieces, stock, settings) =>
    packSheets(
      'skyline',
      pieces,
      stock,
      settings,
      settings.blockGrouping ? withBlockGrouping(fillSkyline) : fillSkyline,
    ),
}
