import { describe, expect, it } from 'vitest'
import { guillotinePacker } from '../src/solver/guillotine'
import { stripPacker } from '../src/solver/strip'
import { piece, sheet, benchmark } from './fixtures/jobs'
import { validateLayout } from './validator'

const pieces = [piece('p1', 600, 400, 4), piece('p2', 300, 300, 10), piece('p3', 150, 75, 24)]
const stock = [sheet('s1', 1220, 2440, 3), sheet('s2', 1000, 2000, null)]

describe('multi-sheet driver', () => {
  for (const packer of [stripPacker, guillotinePacker]) {
    it(`${packer.id}: finishes on one larger sheet when everything fits`, () => {
      const settings = { ...benchmark.settings, sort: 'area' as const }
      const layout = packer.pack(pieces, stock, settings)
      expect(validateLayout(layout, pieces, stock, settings)).toEqual([])
      expect(layout.sheets.map((s) => s.stockId)).toEqual(['s1'])
    })
  }

  it('listed priority keeps the listed order', () => {
    const settings = { ...benchmark.settings, sort: 'area' as const, sheetPriority: 'listed' as const }
    const layout = stripPacker.pack(pieces, [stock[1], stock[0]], settings)
    expect(layout.sheets[0].stockId).toBe('s2')
  })
})
