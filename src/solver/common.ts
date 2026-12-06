/**
 * Shared helpers for every packer: piece expansion, sorting, sheet ordering,
 * rotation rules, and the multi-sheet driver.
 *
 * A packer only implements `FillSheet` (fill ONE sheet from a list of
 * remaining pieces). `packSheets` handles inventory, sheet priority, the
 * Unplaced list, and swapping the last sheet for a smaller one.
 */
import type {
  AlgorithmId,
  CutNode,
  Layout,
  Piece,
  PieceInstance,
  Placement,
  Rect,
  Settings,
  Sheet,
  SheetStock,
  SortMethod,
} from '../types'

/** A piece instance with its piece's size and rotation rule resolved. */
export interface Item extends PieceInstance {
  w: number
  h: number
  canRotate: boolean
  /** Index of the piece line in the input, for 'input' sort. */
  index: number
  /** Total quantity of the piece line, for 'quantity' sort. */
  quantity: number
}

/** Result of filling one sheet. */
export interface SheetFill {
  placements: Placement[]
  /** Guillotine cut tree whose root is the usable area, or null. */
  cutTree: CutNode | null
}

/**
 * Fill one sheet of `stock` with as many of `items` as fit. `items` arrive
 * already sorted. `area` is the usable area (sheet minus edge trim).
 */
export type FillSheet = (area: Rect, items: Item[], settings: Settings, stock: SheetStock) => SheetFill

export function canRotate(piece: Piece, settings: Settings): boolean {
  return piece.canRotate ?? settings.allowRotation
}

/** Expand pieces into one Item per physical piece. uid = `${piece.id}#${n}`. */
export function expandItems(pieces: Piece[], settings: Settings): Item[] {
  const items: Item[] = []
  pieces.forEach((p, index) => {
    for (let n = 0; n < p.quantity; n++) {
      items.push({
        uid: `${p.id}#${n}`,
        pieceId: p.id,
        w: p.w,
        h: p.h,
        canRotate: canRotate(p, settings),
        index,
        quantity: p.quantity,
      })
    }
  })
  return items
}

/** Resolve the sort choice of a single run ('all' → 'area'). */
export function resolveSort(settings: Settings): SortMethod {
  return settings.sort === 'all' ? 'area' : settings.sort
}

const longSide = (i: Item) => Math.max(i.w, i.h)
const shortSide = (i: Item) => Math.min(i.w, i.h)

const comparators: Record<SortMethod, (a: Item, b: Item) => number> = {
  area: (a, b) => b.w * b.h - a.w * a.h || longSide(b) - longSide(a),
  'longest-side': (a, b) => longSide(b) - longSide(a) || shortSide(b) - shortSide(a),
  perimeter: (a, b) => b.w + b.h - (a.w + a.h) || longSide(b) - longSide(a),
  'width-height': (a, b) => b.w - a.w || b.h - a.h,
  'height-width': (a, b) => b.h - a.h || b.w - a.w,
  quantity: (a, b) => b.quantity - a.quantity || b.w * b.h - a.w * a.h,
  input: () => 0,
}

/**
 * Sort items by a method. Stable: ties keep input order, and instances of one
 * piece stay together.
 */
export function sortItems(items: Item[], method: SortMethod): Item[] {
  const cmp = comparators[method]
  return [...items].sort((a, b) => cmp(a, b) || a.index - b.index || a.uid.localeCompare(b.uid))
}

/** Stock lines in the order the Sheet priority setting asks for. */
export function orderStock(stock: SheetStock[], settings: Settings): SheetStock[] {
  const s = [...stock]
  if (settings.sheetPriority === 'smallest-first') s.sort((a, b) => a.w * a.h - b.w * b.h)
  if (settings.sheetPriority === 'largest-first') s.sort((a, b) => b.w * b.h - a.w * a.h)
  return s
}

/** The usable area of a sheet after edge trim. */
export function usableArea(stock: SheetStock, settings: Settings): Rect {
  const t = settings.edgeTrim
  return { x: t, y: t, w: Math.max(0, stock.w - 2 * t), h: Math.max(0, stock.h - 2 * t) }
}

/** Does an item fit in a w × h space, in either allowed orientation? */
export function fitsIn(item: { w: number; h: number; canRotate: boolean }, w: number, h: number): boolean {
  return (item.w <= w && item.h <= h) || (item.canRotate && item.h <= w && item.w <= h)
}

/** Build a Placement for an item at (x, y), rotated or not. */
export function place(item: Item, x: number, y: number, rotated: boolean): Placement {
  return {
    uid: item.uid,
    pieceId: item.pieceId,
    x,
    y,
    w: rotated ? item.h : item.w,
    h: rotated ? item.w : item.h,
    rotated,
  }
}

/** A leaf of the cut tree covering a rect. */
export function leaf(r: Rect, placementUid?: string): CutNode {
  return placementUid === undefined
    ? { kind: 'leaf', x: r.x, y: r.y, w: r.w, h: r.h }
    : { kind: 'leaf', x: r.x, y: r.y, w: r.w, h: r.h, placementUid }
}

/**
 * Split a rect with one cut. 'v' cuts at x = at, 'h' at y = at. Returns the
 * two sides: [before, after]. The kerf band [at, at + kerf) is removed; the
 * after side is clamped to zero size if the kerf eats the rest.
 */
export function splitRect(r: Rect, dir: 'h' | 'v', at: number, kerf: number): [Rect, Rect] {
  if (dir === 'v') {
    const after = Math.min(at + kerf, r.x + r.w)
    return [
      { x: r.x, y: r.y, w: at - r.x, h: r.h },
      { x: after, y: r.y, w: r.x + r.w - after, h: r.h },
    ]
  }
  const after = Math.min(at + kerf, r.y + r.h)
  return [
    { x: r.x, y: r.y, w: r.w, h: at - r.y },
    { x: r.x, y: after, w: r.w, h: r.y + r.h - after },
  ]
}

export interface PackRunInfo {
  algorithm: AlgorithmId
}

/**
 * The multi-sheet driver. Fills one sheet at a time: tries stock lines in
 * priority order (skipping exhausted ones) and uses the first that takes at
 * least one piece. Pieces that fit nowhere go to `unplaced`.
 *
 * Afterwards, the last sheet is swapped for a smaller stock line if one can
 * hold all its pieces (unless priority is 'listed').
 */
export function packSheets(
  algorithm: AlgorithmId,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  fill: FillSheet,
): Layout {
  const method = resolveSort(settings)
  let remaining = sortItems(expandItems(pieces, settings), method)
  const ordered = orderStock(stock, settings)
  const left = new Map(ordered.map((s) => [s.id, s.quantity]))
  const sheets: Sheet[] = []

  const fillOn = (s: SheetStock, items: Item[]): SheetFill =>
    fill(usableArea(s, settings), items, settings, s)

  const inStock = (s: SheetStock) => {
    const q = left.get(s.id)
    return q === null || q === undefined || q > 0
  }
  const bySizeAsc = [...stock].sort((a, b) => a.w * a.h - b.w * b.h)
  const largestUsable = Math.max(0, ...stock.map((s) => usableArea(s, settings)).map((r) => r.w * r.h))

  const fillRemaining = () => {
    while (remaining.length > 0) {
      let used: { s: SheetStock; result: SheetFill } | null = null
      // Finishing check: if everything left fits on one sheet, use the smallest
      // in-stock line that holds it all (unless priority is 'listed').
      const remainingArea = remaining.reduce((a, i) => a + i.w * i.h, 0)
      if (settings.sheetPriority !== 'listed' && remainingArea <= largestUsable) {
        for (const s of bySizeAsc) {
          const r = usableArea(s, settings)
          if (!inStock(s) || r.w * r.h < remainingArea) continue
          const result = fillOn(s, remaining)
          if (result.placements.length === remaining.length) {
            used = { s, result }
            break
          }
        }
      }
      for (const s of used ? [] : ordered) {
        if (!inStock(s)) continue
        const result = fillOn(s, remaining)
        if (result.placements.length > 0) {
          used = { s, result }
          break
        }
      }
      if (!used) break
      const q = left.get(used.s.id)
      if (q !== null && q !== undefined) left.set(used.s.id, q - 1)
      const placedIds = new Set(used.result.placements.map((p) => p.uid))
      remaining = remaining.filter((i) => !placedIds.has(i.uid))
      sheets.push({
        id: `sheet-${sheets.length + 1}`,
        stockId: used.s.id,
        w: used.s.w,
        h: used.s.h,
        placements: used.result.placements,
        cutTree: used.result.cutTree,
      })
    }
  }

  fillRemaining()

  // Swap the last sheet for the smallest stock line that holds all its pieces.
  if (settings.sheetPriority !== 'listed' && sheets.length > 0) {
    const last = sheets[sheets.length - 1]
    const lastStock = stock.find((s) => s.id === last.stockId)!
    const onLast = new Set(last.placements.map((p) => p.uid))
    const lastItems = sortItems(
      expandItems(pieces, settings).filter((i) => onLast.has(i.uid)),
      method,
    )
    const smaller = [...stock]
      .filter((s) => s.w * s.h < lastStock.w * lastStock.h)
      .filter(inStock)
      .sort((a, b) => a.w * a.h - b.w * b.h)
    for (const s of smaller) {
      const result = fillOn(s, lastItems)
      if (result.placements.length === lastItems.length) {
        const q = left.get(s.id)
        if (q !== null && q !== undefined) left.set(s.id, q - 1)
        sheets[sheets.length - 1] = { ...last, stockId: s.id, w: s.w, h: s.h, ...result }
        // The freed sheet goes back into stock; pieces that had no room may fit it.
        const freed = left.get(lastStock.id)
        if (freed !== null && freed !== undefined) left.set(lastStock.id, freed + 1)
        if (remaining.length > 0) fillRemaining()
        break
      }
    }
  }

  return {
    sheets,
    unplaced: remaining.map((i) => ({ uid: i.uid, pieceId: i.pieceId })),
    algorithm,
    sort: method,
    rotation: settings.allowRotation,
    blockGrouping: settings.blockGrouping,
  }
}
