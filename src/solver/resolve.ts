/**
 * "Re-solve the rest": keep the user's locked pieces where they are, fill the
 * free space around them, and pack whatever is left onto new sheets.
 *
 * On a sheet whose locked pieces are guillotine-cuttable, the free panels of
 * that cut tree are filled one by one (largest first) and the fills are
 * grafted into the tree, so the sheet stays guillotine-cuttable. Otherwise the
 * free space is split into disjoint rectangles and the sheet has no tree.
 *
 * Several fills × sorts are tried; the best-scoring layout wins. With
 * partial cuts on, the MaxRects and Skyline fills are tried too, and a
 * layout that fits the partial-cuts level beats one that does not.
 */
import { buildCutTree, fitsPartialLevel } from '../cutTree'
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
} from '../types'
import {
  expandItems,
  packSheets,
  sortItems,
  usableArea,
  type FillSheet,
  type Item,
  type SheetFill,
} from './common'
import { withBlockGrouping } from './grouping'
import { fillGuillotine } from './guillotine'
import { fillMaxRects } from './maxrects'
import { ALL_SORTS } from './portfolio'
import { disjointFreeRects, scoreLayout } from './scoring'
import { fillSkyline } from './skyline'
import { fillStrip } from './strip'

type NamedFill = { name: AlgorithmId; fill: FillSheet }

const FILLS: NamedFill[] = [
  { name: 'guillotine', fill: fillGuillotine },
  { name: 'strip', fill: fillStrip },
]

/** Free-rectangle fills, tried only when partial cuts are allowed. */
const PARTIAL_FILLS: NamedFill[] = [
  { name: 'maxrects', fill: fillMaxRects },
  { name: 'skyline', fill: fillSkyline },
]

/** Empty leaves of a tree, largest first. */
function freeLeaves(tree: CutNode): Rect[] {
  const out: Rect[] = []
  const walk = (n: CutNode) => {
    if (n.kind === 'leaf') {
      if (n.placementUid === undefined && n.w > 0 && n.h > 0) out.push({ x: n.x, y: n.y, w: n.w, h: n.h })
    } else n.children.forEach(walk)
  }
  walk(tree)
  return out.sort((a, b) => b.w * b.h - a.w * a.h)
}

/** Replace the empty leaf covering exactly `r` with `sub`. */
function graft(tree: CutNode, r: Rect, sub: CutNode): CutNode {
  if (tree.kind === 'leaf') {
    const same = tree.x === r.x && tree.y === r.y && tree.w === r.w && tree.h === r.h
    return same && tree.placementUid === undefined ? sub : tree
  }
  return { ...tree, children: [graft(tree.children[0], r, sub), graft(tree.children[1], r, sub)] }
}

/** Fill the free space of one sheet around its (locked) placements. */
function fillAround(
  sheet: Sheet,
  stock: SheetStock,
  items: Item[],
  settings: Settings,
  fill: FillSheet,
): { sheet: Sheet; placed: Set<string> } {
  const area = usableArea(stock, settings)
  const placements: Placement[] = [...sheet.placements]
  const placed = new Set<string>()
  let remaining = items
  let tree = sheet.cutTree ?? buildCutTree(sheet.placements, area, settings.kerf)
  const regions = tree
    ? freeLeaves(tree)
    : disjointFreeRects(area, inflate(sheet.placements, area, settings.kerf))

  for (const region of regions) {
    if (remaining.length === 0) break
    const result: SheetFill = fill(region, remaining, settings, stock)
    if (result.placements.length === 0) continue
    placements.push(...result.placements)
    for (const p of result.placements) placed.add(p.uid)
    remaining = remaining.filter((i) => !placed.has(i.uid))
    if (tree && result.cutTree) tree = graft(tree, region, result.cutTree)
    else tree = null
  }
  return { sheet: { ...sheet, placements, cutTree: tree }, placed }
}

/** Grow obstacles by one kerf on every side (clipped to the area). */
function inflate(ps: Placement[], area: Rect, kerf: number): Rect[] {
  return ps.map((p) => {
    const x = Math.max(area.x, p.x - kerf)
    const y = Math.max(area.y, p.y - kerf)
    return {
      x,
      y,
      w: Math.min(area.x + area.w, p.x + p.w + kerf) - x,
      h: Math.min(area.y + area.h, p.y + p.h + kerf) - y,
    }
  })
}

/** Map `${pieceId}#n` uids of a sub-run back to the real instance uids. */
function remapSheet(sheet: Sheet, map: Map<string, string>): Sheet {
  const re = (uid: string) => map.get(uid) ?? uid
  const walk = (n: CutNode): CutNode =>
    n.kind === 'leaf'
      ? n.placementUid === undefined
        ? n
        : { ...n, placementUid: re(n.placementUid) }
      : { ...n, children: [walk(n.children[0]), walk(n.children[1])] }
  return {
    ...sheet,
    placements: sheet.placements.map((p) => ({ ...p, uid: re(p.uid) })),
    cutTree: sheet.cutTree ? walk(sheet.cutTree) : null,
  }
}

function resolveWith(
  locked: Layout,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  fill: FillSheet,
): Layout {
  const stockById = new Map(stock.map((s) => [s.id, s]))
  const onSheets = new Set(locked.sheets.flatMap((s) => s.placements.map((p) => p.uid)))
  let remaining = sortItems(
    expandItems(pieces, settings).filter((i) => !onSheets.has(i.uid)),
    settings.sort === 'all' ? 'area' : settings.sort,
  )

  // 1. Fill around locked pieces on the sheets that still hold pieces.
  const kept: Sheet[] = []
  for (const sheet of locked.sheets) {
    if (sheet.placements.length === 0) continue
    const s = stockById.get(sheet.stockId)
    if (!s) continue
    const { sheet: filled, placed } = fillAround(sheet, s, remaining, settings, fill)
    kept.push(filled)
    remaining = remaining.filter((i) => !placed.has(i.uid))
  }

  // 2. Pack the rest onto new sheets, within what is left of the inventory.
  const used = new Map<string, number>()
  for (const s of kept) used.set(s.stockId, (used.get(s.stockId) ?? 0) + 1)
  const restStock = stock.map((s) => ({
    ...s,
    quantity: s.quantity === null ? null : Math.max(0, s.quantity - (used.get(s.id) ?? 0)),
  }))
  const byPiece = new Map<string, string[]>()
  for (const i of remaining) byPiece.set(i.pieceId, [...(byPiece.get(i.pieceId) ?? []), i.uid])
  const restPieces = pieces
    .filter((p) => byPiece.has(p.id))
    .map((p) => ({ ...p, quantity: byPiece.get(p.id)!.length }))
  const map = new Map<string, string>()
  for (const [pid, uids] of byPiece) uids.forEach((uid, n) => map.set(`${pid}#${n}`, uid))
  const rest = packSheets(locked.algorithm, restPieces, restStock, settings, fill)

  const sheets = [...kept, ...rest.sheets.map((s) => remapSheet(s, map))].map((s, i) => ({
    ...s,
    id: `sheet-${i + 1}`,
  }))
  const unplaced: PieceInstance[] = rest.unplaced.map((u) => ({
    uid: map.get(u.uid) ?? u.uid,
    pieceId: u.pieceId,
  }))
  return { ...locked, sheets, unplaced, score: undefined }
}

/**
 * Keep the placements in `locked` (normally only the user's locked pieces)
 * and solve every other piece around them. Returns the best-scoring result.
 */
export function resolveRest(
  locked: Layout,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
): Layout {
  const sorts = settings.sort === 'all' ? ALL_SORTS : [settings.sort]
  const partial = settings.partialCuts !== 'off'
  let best: { layout: Layout; total: number; fits: boolean } | null = null
  for (const { name, fill } of partial ? [...FILLS, ...PARTIAL_FILLS] : FILLS) {
    for (const grouped of [false, true]) {
      if (grouped && !settings.blockGrouping) continue
      for (const sort of sorts) {
        const s = { ...settings, sort }
        const layout = {
          ...resolveWith(locked, pieces, stock, s, grouped ? withBlockGrouping(fill) : fill),
          algorithm: name,
          sort,
          blockGrouping: grouped,
        }
        const score = scoreLayout(layout, pieces, s, { stock })
        // At Off nothing is filtered (as before); otherwise fitting the level comes first.
        const fits = !partial || fitsPartialLevel(layout, s)
        if (!best || (fits && !best.fits) || (fits === best.fits && score.total > best.total))
          best = { layout: { ...layout, score }, total: score.total, fits }
      }
    }
  }
  return best!.layout
}
