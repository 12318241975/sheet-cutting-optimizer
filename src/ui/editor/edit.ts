/**
 * Pure layout edits for the manual editor: move pieces between sheets and the
 * Unplaced tray, rotate, validate. Layouts are immutable: an edit returns a new
 * Layout, sharing untouched sheets by reference. Edited sheets get their cut
 * tree rebuilt (null when no longer guillotine-cuttable).
 */
import { usableRect, withRebuiltTree } from '../../cutTree'
import type { Layout, Len, Piece, PieceInstance, Placement, Settings, Sheet } from '../../types'
import { inside, separated } from './geometry'

/** Where a piece goes: a spot on a sheet, or the Unplaced tray. */
export type MoveTarget = { sheetId: string; x: Len; y: Len; rotated: boolean } | 'tray'

export interface PieceMove {
  uid: string
  to: MoveTarget
}

export type PieceLookup = ReadonlyMap<string, Piece>

export function canRotatePiece(piece: Piece | undefined, settings: Settings): boolean {
  return piece?.canRotate ?? settings.allowRotation
}

/** Placed size of a piece. */
export function placedSize(piece: Piece, rotated: boolean): { w: Len; h: Len } {
  return rotated ? { w: piece.h, h: piece.w } : { w: piece.w, h: piece.h }
}

export type Located =
  | { where: 'sheet'; sheetIndex: number; placement: Placement }
  | { where: 'tray'; index: number; instance: PieceInstance }

export function locate(layout: Layout, uid: string): Located | null {
  for (let i = 0; i < layout.sheets.length; i++) {
    const p = layout.sheets[i].placements.find((q) => q.uid === uid)
    if (p) return { where: 'sheet', sheetIndex: i, placement: p }
  }
  const index = layout.unplaced.findIndex((u) => u.uid === uid)
  return index >= 0 ? { where: 'tray', index, instance: layout.unplaced[index] } : null
}

/** Drop the stale solver score: an edited layout is scored by live stats instead. */
function withoutScore(layout: Layout): Layout {
  if (layout.score === undefined) return layout
  const rest = { ...layout }
  delete rest.score
  return rest
}

/**
 * Apply moves. Pieces that change sheet are appended to the target sheet;
 * pieces moved within a sheet keep their index. Pieces sent to the tray are
 * appended to `unplaced`. Unknown uids are ignored. Does not validate.
 */
export function applyMoves(
  layout: Layout,
  moves: readonly PieceMove[],
  pieces: PieceLookup,
  settings: Settings,
): Layout {
  const byUid = new Map<string, PieceMove>()
  for (const m of moves) if (locate(layout, m.uid)) byUid.set(m.uid, m)
  if (byUid.size === 0) return layout

  const pieceIdOf = new Map<string, string>()
  const lockedOf = new Map<string, boolean>()
  for (const s of layout.sheets)
    for (const p of s.placements)
      if (byUid.has(p.uid)) {
        pieceIdOf.set(p.uid, p.pieceId)
        if (p.locked) lockedOf.set(p.uid, true)
      }
  for (const u of layout.unplaced) if (byUid.has(u.uid)) pieceIdOf.set(u.uid, u.pieceId)
  // A piece whose size is unknown can't be re-placed: leave it where it is
  // rather than dropping it from its sheet (moving it to the tray is fine).
  for (const [uid, m] of byUid) if (m.to !== 'tray' && !pieces.get(pieceIdOf.get(uid)!)) byUid.delete(uid)
  if (byUid.size === 0) return layout

  const makePlacement = (uid: string, to: Exclude<MoveTarget, 'tray'>): Placement | null => {
    const pieceId = pieceIdOf.get(uid)!
    const piece = pieces.get(pieceId)
    if (!piece) return null
    const p: Placement = {
      uid,
      pieceId,
      x: to.x,
      y: to.y,
      ...placedSize(piece, to.rotated),
      rotated: to.rotated,
    }
    if (lockedOf.get(uid)) p.locked = true
    return p
  }

  const sheets = layout.sheets.map((sheet) => {
    let touched = false
    const kept: Placement[] = []
    for (const p of sheet.placements) {
      const m = byUid.get(p.uid)
      if (!m) {
        kept.push(p)
        continue
      }
      touched = true
      if (m.to !== 'tray' && m.to.sheetId === sheet.id) {
        const np = makePlacement(p.uid, m.to)
        kept.push(np ?? p)
      }
    }
    // Pieces arriving from another sheet or the tray.
    for (const m of byUid.values()) {
      if (m.to === 'tray' || m.to.sheetId !== sheet.id) continue
      if (sheet.placements.some((p) => p.uid === m.uid)) continue
      const np = makePlacement(m.uid, m.to)
      if (np) {
        kept.push(np)
        touched = true
      }
    }
    return touched ? withRebuiltTree({ ...sheet, placements: kept }, settings) : sheet
  })

  const unplaced = layout.unplaced.filter((u) => {
    const m = byUid.get(u.uid)
    return !m || m.to === 'tray'
  })
  for (const m of byUid.values()) {
    if (m.to !== 'tray') continue
    if (layout.unplaced.some((u) => u.uid === m.uid)) continue
    unplaced.push({ uid: m.uid, pieceId: pieceIdOf.get(m.uid)! })
  }

  return withoutScore({ ...layout, sheets, unplaced })
}

export type Issue = 'overlap' | 'outside'

/** Pieces that overlap (closer than the kerf) or leave the usable area. */
export function layoutIssues(layout: Layout, settings: Settings): Map<string, Issue> {
  const out = new Map<string, Issue>()
  for (const sheet of layout.sheets) {
    const area = usableRect(sheet, settings)
    const ps = [...sheet.placements].sort((a, b) => a.x - b.x)
    for (const p of ps) if (!inside(p, area)) out.set(p.uid, 'outside')
    // Sweep on x: only pieces whose x-ranges come within a kerf can collide.
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i]
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j]
        if (b.x >= a.x + a.w + settings.kerf) break
        if (!separated(a, b, settings.kerf)) {
          if (!out.has(a.uid)) out.set(a.uid, 'overlap')
          if (!out.has(b.uid)) out.set(b.uid, 'overlap')
        }
      }
    }
  }
  return out
}

/** Ids of sheets with pieces that have no guillotine cut tree. */
export function nonGuillotineSheets(layout: Layout): string[] {
  return layout.sheets.filter((s) => s.placements.length > 0 && !s.cutTree).map((s) => s.id)
}

/** Rebuild every sheet's cut tree (after kerf or edge trim changed). */
export function rebuildAllTrees(layout: Layout, settings: Settings): Layout {
  return { ...layout, sheets: layout.sheets.map((s) => withRebuiltTree(s, settings)) }
}

/**
 * For "Re-solve the rest": the layout with only locked pieces left on their
 * sheets; every other placed piece joins the Unplaced list.
 */
export function lockedOnly(layout: Layout, settings: Settings): Layout {
  const freed: PieceInstance[] = []
  const sheets: Sheet[] = layout.sheets.map((s) => {
    const keep = s.placements.filter((p) => p.locked)
    if (keep.length === s.placements.length) return s
    for (const p of s.placements) if (!p.locked) freed.push({ uid: p.uid, pieceId: p.pieceId })
    return withRebuiltTree({ ...s, placements: keep }, settings)
  })
  return withoutScore({ ...layout, sheets, unplaced: [...layout.unplaced, ...freed] })
}

/** Set or clear `locked` on placements. */
export function setLocked(layout: Layout, uids: ReadonlySet<string>, locked: boolean): Layout {
  let changed = false
  const sheets = layout.sheets.map((s) => {
    if (!s.placements.some((p) => uids.has(p.uid) && !!p.locked !== locked)) return s
    changed = true
    return {
      ...s,
      placements: s.placements.map((p) => {
        if (!uids.has(p.uid) || !!p.locked === locked) return p
        if (locked) return { ...p, locked: true }
        const rest = { ...p }
        delete rest.locked
        return rest
      }),
    }
  })
  return changed ? { ...layout, sheets } : layout
}

/** A new empty sheet of a stock line, with a unique id. */
export function addSheet(
  layout: Layout,
  stockLine: { id: string; w: Len; h: Len },
  settings: Settings,
): Layout {
  const ids = new Set(layout.sheets.map((s) => s.id))
  let n = layout.sheets.length + 1
  while (ids.has(`sheet-${n}`)) n++
  const sheet = withRebuiltTree(
    {
      id: `sheet-${n}`,
      stockId: stockLine.id,
      w: stockLine.w,
      h: stockLine.h,
      placements: [],
      cutTree: null,
    },
    settings,
  )
  return withoutScore({ ...layout, sheets: [...layout.sheets, sheet] })
}

export function removeEmptySheet(layout: Layout, sheetId: string): Layout {
  const s = layout.sheets.find((q) => q.id === sheetId)
  if (!s || s.placements.length > 0) return layout
  return withoutScore({ ...layout, sheets: layout.sheets.filter((q) => q.id !== sheetId) })
}
