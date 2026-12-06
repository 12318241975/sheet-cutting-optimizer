/**
 * Strip / shelf packing (algorithm 1).
 *
 * The usable area is cut into full-width strips (first-level cuts edge to
 * edge). Each strip is cut into columns, and each column into the pieces
 * stacked in it, with a trim cut where a piece is narrower than its column:
 * a 3-stage guillotine layout that is simple to cut by hand.
 *
 * Both strip directions are tried (horizontal strips across the width, and
 * vertical strips) and the better fill of the sheet is kept.
 */
import type { CutNode, Packer, Placement, Rect, Settings } from '../types'
import { leaf, packSheets, splitRect, type FillSheet, type Item, type SheetFill } from './common'
import { withBlockGrouping } from './grouping'

/** An item in a chosen orientation. `idx` indexes the item list. */
interface Oriented {
  idx: number
  w: number
  h: number
  rotated: boolean
}

/** A column of a strip: pieces stacked top to bottom, `w` wide. */
interface Column {
  w: number
  cells: Oriented[]
}

/** A strip `h` high, cut into columns left to right. */
interface Strip {
  h: number
  columns: Column[]
}

/** Placed area of a column. */
const colArea = (c: Column) => c.cells.reduce((a, o) => a + o.w * o.h, 0)
const stripArea = (s: Strip) => s.columns.reduce((a, c) => a + colArea(c), 0)

/**
 * Build a chain of parallel cuts across `r`: parts of the given sizes, kerf
 * apart, starting at the panel's near edge. No cut is made where a part
 * reaches the far edge exactly; the rest after the last part is a leaf.
 */
export function chain(
  r: Rect,
  dir: 'h' | 'v',
  sizes: number[],
  kerf: number,
  build: (i: number, sub: Rect) => CutNode,
  offset = 0,
): CutNode {
  if (offset >= sizes.length) return leaf(r)
  const s = sizes[offset]
  const len = dir === 'h' ? r.h : r.w
  if (s >= len) return build(offset, r)
  const start = dir === 'h' ? r.y : r.x
  const [a, b] = splitRect(r, dir, start + s, kerf)
  return {
    kind: 'split',
    x: r.x,
    y: r.y,
    w: r.w,
    h: r.h,
    dir,
    at: start + s,
    children: [build(offset, a), chain(b, dir, sizes, kerf, build, offset + 1)],
  }
}

/** Fill one area with horizontal strips. Coordinates are those of `area`. */
type OpenerPolicy = 'best' | 'tall' | 'flat'

function packHorizontal(area: Rect, items: Item[], kerf: number, policy: OpenerPolicy = 'best'): SheetFill {
  const n = items.length
  const used = new Uint8Array(n)
  const W = area.w

  /** Orientations of item i that fit in maxW × maxH. */
  const orientations = (i: number, maxW: number, maxH: number): Oriented[] => {
    const it = items[i]
    const out: Oriented[] = []
    if (it.w <= maxW && it.h <= maxH) out.push({ idx: i, w: it.w, h: it.h, rotated: false })
    if (it.canRotate && it.w !== it.h && it.h <= maxW && it.w <= maxH)
      out.push({ idx: i, w: it.h, h: it.w, rotated: true })
    return out
  }

  /** First free item (not used, not taken) that fits in maxW × maxH. */
  const findFirst = (maxW: number, maxH: number, taken: Set<number>): number => {
    if (maxW <= 0 || maxH <= 0) return -1
    let failW = -1
    let failH = -1
    for (let i = 0; i < n; i++) {
      if (used[i] || taken.has(i)) continue
      const it = items[i]
      if (it.w === failW && it.h === failH) continue
      if (it.w > 0 && it.h > 0 && orientations(i, maxW, maxH).length > 0) return i
      failW = it.w
      failH = it.h
    }
    return -1
  }

  /** Stack pieces under `opener` in a column `opener.w` wide and `sh` high. */
  const buildColumn = (sh: number, opener: Oriented, taken: Set<number>): Column => {
    const col: Column = { w: opener.w, cells: [opener] }
    taken.add(opener.idx)
    let usedH = opener.h
    for (;;) {
      const rem = sh - usedH - kerf
      const i = findFirst(col.w, rem, taken)
      if (i < 0) break
      // Prefer the orientation that fills the column width.
      const o = orientations(i, col.w, rem).sort((a, b) => b.w - a.w || a.h - b.h)[0]
      col.cells.push(o)
      taken.add(i)
      usedH += kerf + o.h
    }
    return col
  }

  /** Pick the column orientation that fills its column best. */
  const bestColumn = (sh: number, options: Oriented[], taken: Set<number>): Column => {
    let best: Oriented = options[0]
    let bestEff = -1
    for (const o of options) {
      if (options.length === 1) break
      const col = buildColumn(sh, o, new Set(taken))
      const eff = colArea(col) / (col.w * sh)
      if (eff > bestEff) {
        bestEff = eff
        best = o
      }
    }
    return buildColumn(sh, best, taken)
  }

  /** Fill a strip `sh` high whose first column starts with `opener`. */
  const buildStrip = (sh: number, opener: Oriented, taken: Set<number>): Strip => {
    const strip: Strip = { h: sh, columns: [buildColumn(sh, opener, taken)] }
    let x = opener.w
    for (;;) {
      const remW = W - x - kerf
      const i = findFirst(remW, sh, taken)
      if (i < 0) break
      const col = bestColumn(sh, orientations(i, remW, sh), taken)
      strip.columns.push(col)
      x += kerf + col.w
    }
    return strip
  }

  const strips: Strip[] = []
  let y = 0
  for (;;) {
    const remH = strips.length === 0 ? area.h : area.h - y - kerf
    const i = findFirst(W, remH, new Set())
    if (i < 0) break
    let options = orientations(i, W, remH)
    if (policy !== 'best' && options.length > 1)
      options = [options.reduce((a, b) => ((policy === 'tall' ? b.h > a.h : b.h < a.h) ? b : a))]
    let best: Strip | null = null
    let bestEff = -1
    for (const o of options) {
      const s = buildStrip(o.h, o, new Set())
      const eff = stripArea(s) / (W * (o.h + kerf))
      if (eff > bestEff) {
        bestEff = eff
        best = s
      }
    }
    const strip = best!
    for (const c of strip.columns) for (const o of c.cells) used[o.idx] = 1
    strips.push(strip)
    y = strips.length === 1 ? strip.h : y + kerf + strip.h
  }

  if (strips.length === 0) return { placements: [], cutTree: null }

  const placements: Placement[] = []
  const cell = (o: Oriented, r: Rect): CutNode => {
    const it = items[o.idx]
    const p: Placement = {
      uid: it.uid,
      pieceId: it.pieceId,
      x: r.x,
      y: r.y,
      w: o.w,
      h: o.h,
      rotated: o.rotated,
    }
    placements.push(p)
    // Trim the piece off the side of its column cell when narrower.
    return chain(r, 'v', [o.w], kerf, (_, sub) => leaf(sub, it.uid))
  }
  const cutTree = chain(
    area,
    'h',
    strips.map((s) => s.h),
    kerf,
    (si, sr) =>
      chain(
        sr,
        'v',
        strips[si].columns.map((c) => c.w),
        kerf,
        (ci, cr) => {
          const col = strips[si].columns[ci]
          return chain(
            cr,
            'h',
            col.cells.map((o) => o.h),
            kerf,
            (k, r) => cell(col.cells[k], r),
          )
        },
      ),
  )
  return { placements, cutTree }
}

const transposeRect = <T extends Rect>(r: T): T => ({ ...r, x: r.y, y: r.x, w: r.h, h: r.w })

function transposeTree(n: CutNode): CutNode {
  if (n.kind === 'leaf') return transposeRect(n)
  return {
    ...transposeRect(n),
    dir: n.dir === 'h' ? 'v' : 'h',
    children: [transposeTree(n.children[0]), transposeTree(n.children[1])],
  }
}

/** Number of split nodes (cuts) in a tree. */
export function countCuts(n: CutNode | null): number {
  if (!n || n.kind === 'leaf') return 0
  return 1 + countCuts(n.children[0]) + countCuts(n.children[1])
}

const POLICIES: OpenerPolicy[] = ['best', 'tall', 'flat']

const placedArea = (f: SheetFill) => f.placements.reduce((a, p) => a + p.w * p.h, 0)

/** Strip packing of one sheet: the better of horizontal and vertical strips. */
export const fillStrip: FillSheet = (area: Rect, items: Item[], settings: Settings): SheetFill => {
  const kerf = settings.kerf
  const transposed = items.map((i) => ({ ...i, w: i.h, h: i.w }))
  let best: SheetFill | null = null
  let bestArea = -1
  let bestCuts = 0
  for (const policy of POLICIES) {
    const horizontal = packHorizontal(area, items, kerf, policy)
    const t = packHorizontal(transposeRect(area), transposed, kerf, policy)
    const vertical: SheetFill = {
      placements: t.placements.map(transposeRect),
      cutTree: t.cutTree && transposeTree(t.cutTree),
    }
    for (const f of [horizontal, vertical]) {
      const a = placedArea(f)
      const c = countCuts(f.cutTree)
      if (a > bestArea || (a === bestArea && c < bestCuts)) {
        best = f
        bestArea = a
        bestCuts = c
      }
    }
  }
  return best!
}

export const stripPacker: Packer = {
  id: 'strip',
  pack: (pieces, stock, settings) =>
    packSheets(
      'strip',
      pieces,
      stock,
      settings,
      settings.blockGrouping ? withBlockGrouping(fillStrip) : fillStrip,
    ),
}
