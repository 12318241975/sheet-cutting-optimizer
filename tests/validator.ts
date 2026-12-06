/**
 * The shared layout validator. Every packer test runs it.
 *
 * Checks: integer coordinates, sheets match stock, inventory limits, every
 * placement matches its piece (rotation allowed), inside the usable area
 * (edge trim), kerf gap between every pair of pieces (no overlaps), each
 * piece instance exactly once (placed or unplaced), and — when present — the
 * cut tree partitions the usable area and its leaves match the placements.
 * With partial cuts off, every sheet must have a cut tree. No unplaced piece
 * may fit an empty sheet of a stock line that still has quantity left.
 *
 * Usable area and rotation rules are computed here independently of the
 * solver code under test.
 */
import type { CutNode, Layout, Piece, Placement, Rect, Settings, SheetStock } from '../src/types'

const canRotate = (p: Piece, s: Settings) => p.canRotate ?? s.allowRotation

function usableArea(s: SheetStock, settings: Settings): Rect {
  const t = settings.edgeTrim
  return { x: t, y: t, w: Math.max(0, s.w - 2 * t), h: Math.max(0, s.h - 2 * t) }
}

export function validateLayout(
  layout: Layout,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  /** Opt-outs for tests that build deliberately partial layouts by hand. */
  opts: { requireTree?: boolean; checkUnplaced?: boolean } = {},
): string[] {
  const { requireTree = true, checkUnplaced = true } = opts
  const errors: string[] = []
  const pieceById = new Map(pieces.map((p) => [p.id, p]))
  const stockById = new Map(stock.map((s) => [s.id, s]))
  const seen = new Map<string, number>()
  const count = (uid: string) => seen.set(uid, (seen.get(uid) ?? 0) + 1)
  const usedStock = new Map<string, number>()

  const sheetIds = new Set(layout.sheets.map((s) => s.id))
  if (sheetIds.size !== layout.sheets.length) errors.push('sheet ids are not unique')

  for (const sheet of layout.sheets) {
    if (requireTree && settings.partialCuts === 'off' && sheet.placements.length > 0 && !sheet.cutTree)
      errors.push(`${sheet.id}: no cut tree although partial cuts are off`)
    const s = stockById.get(sheet.stockId)
    if (!s) {
      errors.push(`${sheet.id}: unknown stock ${sheet.stockId}`)
      continue
    }
    if (s.w !== sheet.w || s.h !== sheet.h) errors.push(`${sheet.id}: size differs from stock ${s.id}`)
    usedStock.set(s.id, (usedStock.get(s.id) ?? 0) + 1)
    const area = usableArea(s, settings)

    for (const p of sheet.placements) {
      count(p.uid)
      const piece = pieceById.get(p.pieceId)
      if (!piece) {
        errors.push(`${sheet.id}: ${p.uid} has unknown piece ${p.pieceId}`)
        continue
      }
      if (!p.uid.startsWith(`${p.pieceId}#`)) errors.push(`${p.uid}: uid does not match piece ${p.pieceId}`)
      if (![p.x, p.y, p.w, p.h].every(Number.isInteger)) errors.push(`${p.uid}: non-integer coordinates`)
      const expected = p.rotated ? [piece.h, piece.w] : [piece.w, piece.h]
      if (p.w !== expected[0] || p.h !== expected[1]) errors.push(`${p.uid}: size ${p.w}x${p.h} wrong`)
      if (p.rotated && !canRotate(piece, settings) && piece.w !== piece.h)
        errors.push(`${p.uid}: rotated but rotation not allowed`)
      if (p.x < area.x || p.y < area.y || p.x + p.w > area.x + area.w || p.y + p.h > area.y + area.h)
        errors.push(`${sheet.id}: ${p.uid} outside usable area (edge trim)`)
    }

    const ps = sheet.placements
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        if (!separated(ps[i], ps[j], settings.kerf))
          errors.push(`${sheet.id}: ${ps[i].uid} and ${ps[j].uid} overlap or closer than kerf`)
      }
    }

    if (sheet.cutTree)
      errors.push(...checkTree(sheet.cutTree, area, sheet.placements, settings.kerf, sheet.id))
  }

  for (const [id, used] of usedStock) {
    const q = stockById.get(id)?.quantity
    if (q !== null && q !== undefined && used > q) errors.push(`stock ${id}: used ${used} > ${q} available`)
  }

  for (const u of layout.unplaced) {
    count(u.uid)
    const piece = pieceById.get(u.pieceId)
    if (!piece || !checkUnplaced) continue
    for (const st of stock) {
      const left = st.quantity === null ? Infinity : st.quantity - (usedStock.get(st.id) ?? 0)
      const a = usableArea(st, settings)
      const fits =
        (piece.w <= a.w && piece.h <= a.h) || (canRotate(piece, settings) && piece.h <= a.w && piece.w <= a.h)
      if (left > 0 && fits) {
        errors.push(`${u.uid}: unplaced but fits an unused ${st.id} sheet`)
        break
      }
    }
  }
  for (const piece of pieces) {
    for (let n = 0; n < piece.quantity; n++) {
      const uid = `${piece.id}#${n}`
      const c = seen.get(uid) ?? 0
      if (c !== 1) errors.push(`${uid}: appears ${c} times (expected 1)`)
      seen.delete(uid)
    }
  }
  for (const uid of seen.keys()) errors.push(`${uid}: not in the input`)
  return errors
}

/** True if two pieces are at least `kerf` apart on some axis. */
export function separated(a: Rect, b: Rect, kerf: number): boolean {
  return (
    a.x + a.w + kerf <= b.x || b.x + b.w + kerf <= a.x || a.y + a.h + kerf <= b.y || b.y + b.h + kerf <= a.y
  )
}

function sameRect(a: Rect, b: Rect) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
}

function checkTree(
  root: CutNode,
  area: Rect,
  placements: Placement[],
  kerf: number,
  sheetId: string,
): string[] {
  const errors: string[] = []
  if (!sameRect(root, area)) errors.push(`${sheetId}: cut tree root is not the usable area`)
  const byUid = new Map(placements.map((p) => [p.uid, p]))
  const leafUids = new Set<string>()

  const walk = (n: CutNode) => {
    if (n.w < 0 || n.h < 0) errors.push(`${sheetId}: negative node size`)
    if (n.kind === 'leaf') {
      if (n.placementUid !== undefined) {
        const p = byUid.get(n.placementUid)
        if (!p) errors.push(`${sheetId}: leaf ${n.placementUid} has no placement`)
        else if (!sameRect(p, n))
          errors.push(`${sheetId}: leaf ${n.placementUid} does not match its placement`)
        if (leafUids.has(n.placementUid)) errors.push(`${sheetId}: ${n.placementUid} in two leaves`)
        leafUids.add(n.placementUid)
      }
      return
    }
    const [a, b] = n.children
    const end = n.dir === 'v' ? n.x + n.w : n.y + n.h
    const start = n.dir === 'v' ? n.x : n.y
    if (n.at <= start || n.at >= end) errors.push(`${sheetId}: cut at ${n.at} outside its panel`)
    const after = Math.min(n.at + kerf, end)
    const ea: Rect =
      n.dir === 'v' ? { x: n.x, y: n.y, w: n.at - n.x, h: n.h } : { x: n.x, y: n.y, w: n.w, h: n.at - n.y }
    const eb: Rect =
      n.dir === 'v'
        ? { x: after, y: n.y, w: end - after, h: n.h }
        : { x: n.x, y: after, w: n.w, h: end - after }
    if (!sameRect(a, ea) || !sameRect(b, eb)) errors.push(`${sheetId}: split children do not match the cut`)
    walk(a)
    walk(b)
  }
  walk(root)
  for (const p of placements)
    if (!leafUids.has(p.uid)) errors.push(`${sheetId}: ${p.uid} not in the cut tree`)
  return errors
}
