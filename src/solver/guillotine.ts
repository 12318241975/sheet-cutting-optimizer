/**
 * Guillotine best-fit packer (brief, Solver algorithm 2).
 *
 * Keeps a list of free panels, each a leaf of the cut tree being built. Each
 * item goes into the free panel and orientation with the least waste (best
 * area fit; ties: best short-side fit, then topmost/leftmost panel). The
 * leftover is split with the shorter-leftover-axis rule, which keeps the
 * larger offcut whole; the opposite first-cut order is also tried per sheet
 * and the fill placing more area is kept. Items that fit no free panel are
 * skipped; the multi-sheet driver sends them on to the next sheet or to
 * Unplaced.
 */
import type { CutDirection, CutNode, Packer, Placement, Rect, Settings } from '../types'
import { packSheets, place, splitRect, type FillSheet, type Item, type SheetFill } from './common'
import { withBlockGrouping } from './grouping'

/** How to split a free panel's leftover after placing a piece in its top-left corner. */
export type SplitRule =
  /** Shorter leftover axis: cut across the shorter leftover first, so the larger offcut stays whole. */
  | 'slas'
  /** Longer leftover axis (the opposite first-cut order). */
  | 'llas'

/** Mutable cut-tree node used while building. */
interface MNode {
  r: Rect
  uid?: string
  dir?: CutDirection
  at?: number
  kids?: [MNode, MNode]
}

interface Fill {
  placements: Placement[]
  root: MNode
  placedArea: number
  cuts: number
}

/** Fill one sheet with a given split rule. */
function fillWithRule(area: Rect, items: Item[], settings: Settings, rule: SplitRule): Fill {
  const kerf = settings.kerf
  const root: MNode = { r: area }
  // Free leaves with positive size.
  const free: MNode[] = area.w > 0 && area.h > 0 ? [root] : []
  const placements: Placement[] = []
  let placedArea = 0
  let cuts = 0

  // Split `node` once; returns [before, after] children, after possibly zero-size.
  const cut = (node: MNode, dir: CutDirection, at: number): [MNode, MNode] => {
    const [a, b] = splitRect(node.r, dir, at, kerf)
    const kids: [MNode, MNode] = [{ r: a }, { r: b }]
    node.dir = dir
    node.at = at
    node.kids = kids
    cuts++
    return kids
  }

  interface Fit {
    i: number
    rot: boolean
    waste: number
    short: number
  }
  // Best free panel and orientation for an item, or null if it fits nowhere.
  const findFit = (item: Item): Fit | null => {
    let best: Fit | null = null
    for (let i = 0; i < free.length; i++) {
      const f = free[i].r
      for (let o = 0; o < 2; o++) {
        const rot = o === 1
        if (rot && (!item.canRotate || item.w === item.h)) continue
        const pw = rot ? item.h : item.w
        const ph = rot ? item.w : item.h
        if (pw > f.w || ph > f.h) continue
        const waste = f.w * f.h - pw * ph
        const short = Math.min(f.w - pw, f.h - ph)
        let better = !best || waste < best.waste || (waste === best.waste && short < best.short)
        if (best && !better && waste === best.waste && short === best.short) {
          const b = free[best.i].r
          better = f.y < b.y || (f.y === b.y && f.x < b.x)
        }
        if (better) best = { i, rot, waste, short }
      }
    }
    return best
  }

  for (const item of items) {
    const fit = findFit(item)
    if (!fit) continue
    const best = fit.i
    const bestRot = fit.rot

    const node = free[best]
    const f = node.r
    free[best] = free[free.length - 1]
    free.pop()

    const p = place(item, f.x, f.y, bestRot)
    placements.push(p)
    placedArea += p.w * p.h

    const rw = f.w - p.w
    const bh = f.h - p.h
    // SLAS: when the leftover to the right is the longer one, cut vertically
    // first so the right offcut keeps the full panel height (and vice versa).
    const vFirst = rule === 'slas' ? rw > bh : rw <= bh

    const addFree = (n: MNode) => {
      if (n.r.w > 0 && n.r.h > 0) free.push(n)
    }

    let pieceNode = node
    if (vFirst) {
      if (rw > 0) {
        const [col, right] = cut(node, 'v', f.x + p.w)
        addFree(right)
        pieceNode = col
      }
      if (bh > 0) {
        const [top, bottom] = cut(pieceNode, 'h', f.y + p.h)
        addFree(bottom)
        pieceNode = top
      }
    } else {
      if (bh > 0) {
        const [row, bottom] = cut(node, 'h', f.y + p.h)
        addFree(bottom)
        pieceNode = row
      }
      if (rw > 0) {
        const [left, right] = cut(pieceNode, 'v', f.x + p.w)
        addFree(right)
        pieceNode = left
      }
    }
    pieceNode.uid = p.uid
  }

  return { placements, root, placedArea, cuts }
}

function toCutNode(n: MNode): CutNode {
  const { x, y, w, h } = n.r
  if (n.kids) {
    return {
      kind: 'split',
      x,
      y,
      w,
      h,
      dir: n.dir!,
      at: n.at!,
      children: [toCutNode(n.kids[0]), toCutNode(n.kids[1])],
    }
  }
  return n.uid === undefined
    ? { kind: 'leaf', x, y, w, h }
    : { kind: 'leaf', x, y, w, h, placementUid: n.uid }
}

/**
 * Build a FillSheet that runs each split rule and keeps the fill that places
 * the most piece area (ties: fewer cuts, then rule order).
 */
export function makeGuillotineFill(rules: SplitRule[]): FillSheet {
  return (area, items, settings): SheetFill => {
    let best: Fill | null = null
    for (const rule of rules) {
      const f = fillWithRule(area, items, settings, rule)
      if (!best || f.placedArea > best.placedArea || (f.placedArea === best.placedArea && f.cuts < best.cuts))
        best = f
    }
    if (!best || best.placements.length === 0) return { placements: [], cutTree: null }
    return { placements: best.placements, cutTree: toCutNode(best.root) }
  }
}

/**
 * Fill one sheet: SLAS, plus the opposite first-cut order (LLAS) as a second
 * try; the fill that places more area wins, SLAS on ties.
 */
export const fillGuillotine: FillSheet = makeGuillotineFill(['slas', 'llas'])

export const guillotinePacker: Packer = {
  id: 'guillotine',
  pack: (pieces, stock, settings) =>
    packSheets(
      'guillotine',
      pieces,
      stock,
      settings,
      settings.blockGrouping ? withBlockGrouping(fillGuillotine) : fillGuillotine,
    ),
}
