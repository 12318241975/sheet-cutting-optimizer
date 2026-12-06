/** Whole-layout statistics, built from per-sheet stats in the cut tree module. */
import { sheetStats, type Offcut } from '../cutTree'
import type { Layout, Settings } from '../types'

export interface LayoutStats {
  sheetsUsed: number
  placedArea: number
  sheetArea: number
  /** Placed piece area ÷ area of sheets used, 0–1. */
  utilization: number
  cutCount: number
  placedCount: number
  unplacedCount: number
  /** Per sheet, in layout order. */
  sheets: { utilization: number; cutCount: number; leftovers: Offcut[]; guillotine: boolean }[]
}

export function layoutStats(layout: Layout, settings: Settings): LayoutStats {
  const sheets = layout.sheets.map((s) => sheetStats(s, settings))
  const placedArea = sheets.reduce((a, s) => a + s.placedArea, 0)
  const sheetArea = sheets.reduce((a, s) => a + s.sheetArea, 0)
  return {
    sheetsUsed: layout.sheets.length,
    placedArea,
    sheetArea,
    utilization: sheetArea > 0 ? placedArea / sheetArea : 0,
    cutCount: sheets.reduce((a, s) => a + s.cutCount, 0),
    placedCount: layout.sheets.reduce((a, s) => a + s.placements.length, 0),
    unplacedCount: layout.unplaced.length,
    sheets: sheets.map((s) => ({
      utilization: s.utilization,
      cutCount: s.cutCount,
      leftovers: s.leftovers,
      guillotine: s.guillotine,
    })),
  }
}
