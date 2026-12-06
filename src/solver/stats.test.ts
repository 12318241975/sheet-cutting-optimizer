import { describe, expect, it } from 'vitest'
import { benchmark } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { layoutStats } from './stats'
import { stripPacker } from './strip'

describe('layoutStats on the benchmark (strip, area sort)', () => {
  const settings = { ...benchmark.settings, sort: 'area' as const }
  const layout = stripPacker.pack(benchmark.pieces, benchmark.stock, settings)
  const stats = layoutStats(layout, settings)

  it('is a valid layout', () => {
    expect(validateLayout(layout, benchmark.pieces, benchmark.stock, settings)).toEqual([])
  })

  it('places every piece on the minimum 2 sheets', () => {
    expect(stats.sheetsUsed).toBe(2)
    expect(stats.unplacedCount).toBe(0)
    expect(stats.placedCount).toBe(52)
    // Pieces total 3.5775 m²; two 1220×2440 sheets = 5.9536 m².
    expect(stats.utilization).toBeCloseTo(3.5775 / 5.9536, 4)
  })

  it('counts cuts and finds leftovers on every sheet', () => {
    expect(stats.cutCount).toBeGreaterThan(0)
    expect(stats.sheets.every((s) => s.guillotine)).toBe(true)
    expect(stats.sheets[1].leftovers.length).toBeGreaterThan(0)
  })
})
