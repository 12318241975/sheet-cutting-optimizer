/**
 * Test helpers for the cut tree module: turn bare placements into a Layout the
 * shared validator can check, and generate random guillotine layouts.
 * Only imported by tests.
 */
import type { CutNode, Layout, Piece, Placement, Rect, Settings, SheetStock } from '../types'
import { DEFAULT_SETTINGS } from '../types'

export interface SingleSheetJob {
  layout: Layout
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
}

/** Placement with uid `q<i>#0` and a matching one-off Piece. */
export function pl(i: number, x: number, y: number, w: number, h: number): Placement {
  return { uid: `q${i}#0`, pieceId: `q${i}`, x, y, w, h, rotated: false }
}

/** Wrap one sheet's placements and tree into a job for `validateLayout`. */
export function singleSheetJob(
  sheetW: number,
  sheetH: number,
  placements: Placement[],
  cutTree: CutNode | null,
  settings: Partial<Settings> = {},
): SingleSheetJob {
  const s: Settings = { ...DEFAULT_SETTINGS, ...settings }
  const pieces: Piece[] = placements.map((p) => ({ id: p.pieceId, w: p.w, h: p.h, quantity: 1 }))
  const stock: SheetStock[] = [{ id: 's1', w: sheetW, h: sheetH, quantity: null }]
  return {
    layout: {
      sheets: [{ id: 'sheet-1', stockId: 's1', w: sheetW, h: sheetH, placements, cutTree }],
      unplaced: [],
      algorithm: 'guillotine',
      sort: 'area',
      rotation: true,
      blockGrouping: false,
    },
    pieces,
    stock,
    settings: s,
  }
}

/**
 * A random layout that is guillotine by construction: split the area at
 * random, then put a random-size piece in each leaf panel (top-left, or offset
 * by more than a kerf), or leave the leaf empty.
 */
export function randomGuillotineLayout(r: () => number, area: Rect, kerf: number, depth = 7): Placement[] {
  const out: Placement[] = []
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
  const go = (p: Rect, d: number) => {
    if (p.w <= 0 || p.h <= 0) return
    const dir = r() < 0.5 ? 'v' : 'h'
    const len = dir === 'v' ? p.w : p.h
    if (d > 0 && len > 2 * kerf + 40 && r() < 0.85) {
      const start = dir === 'v' ? p.x : p.y
      const at = start + int(20, len - kerf - 20)
      if (dir === 'v') {
        go({ ...p, w: at - p.x }, d - 1)
        go({ ...p, x: at + kerf, w: p.x + p.w - at - kerf }, d - 1)
      } else {
        go({ ...p, h: at - p.y }, d - 1)
        go({ ...p, y: at + kerf, h: p.y + p.h - at - kerf }, d - 1)
      }
      return
    }
    if (r() < 0.15) return // leftover
    let w = r() < 0.5 ? p.w : int(1, p.w)
    let h = r() < 0.5 ? p.h : int(1, p.h)
    let x = p.x
    let y = p.y
    if (r() < 0.3 && p.w - w > kerf + 1) x = p.x + int(kerf + 1, p.w - w)
    if (r() < 0.3 && p.h - h > kerf + 1) y = p.y + int(kerf + 1, p.h - h)
    w = Math.min(w, p.x + p.w - x)
    h = Math.min(h, p.y + p.h - y)
    out.push(pl(out.length, x, y, w, h))
  }
  go(area, depth)
  return out
}
