import { describe, expect, it } from 'vitest'
import { allJobs, benchmark } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import type { Layout } from '../types'
import { guillotinePacker } from './guillotine'
import { resolveRest } from './resolve'
import { stripPacker } from './strip'

/** Lock every n-th piece on every sheet and drop the others to Unplaced. */
function lockSome(layout: Layout, every: number): Layout {
  const freed = layout.sheets.flatMap((s) => s.placements.filter((_, i) => i % every !== 0))
  return {
    ...layout,
    sheets: layout.sheets.map((s) => ({
      ...s,
      placements: s.placements.filter((_, i) => i % every === 0).map((p) => ({ ...p, locked: true })),
      cutTree: null,
    })),
    unplaced: [...layout.unplaced, ...freed.map((p) => ({ uid: p.uid, pieceId: p.pieceId }))],
  }
}

describe('resolveRest', () => {
  it('keeps locked pieces exactly where they are and places the rest', () => {
    const settings = { ...benchmark.settings, sort: 'area' as const }
    const solved = stripPacker.pack(benchmark.pieces, benchmark.stock, settings)
    const locked = lockSome(solved, 3)
    const result = resolveRest(locked, benchmark.pieces, benchmark.stock, settings)
    expect(validateLayout(result, benchmark.pieces, benchmark.stock, settings)).toEqual([])
    const lockedBefore = locked.sheets.flatMap((s) => s.placements)
    const after = new Map(result.sheets.flatMap((s) => s.placements).map((p) => [p.uid, p]))
    for (const p of lockedBefore) expect(after.get(p.uid)).toEqual(p)
    expect(result.unplaced).toEqual([])
  })

  it('stays valid on every job, for both packers, with partial cuts off', () => {
    for (const job of allJobs) {
      for (const packer of [stripPacker, guillotinePacker]) {
        const settings = { ...job.settings, sort: 'all' as const }
        const solved = packer.pack(job.pieces, job.stock, { ...settings, sort: 'area' })
        const result = resolveRest(lockSome(solved, 4), job.pieces, job.stock, settings)
        // A hand-locked arrangement may be non-guillotine; fills around it are not required to be.
        expect(
          validateLayout(result, job.pieces, job.stock, settings, { requireTree: false }),
          `${job.name} ${packer.id}`,
        ).toEqual([])
      }
    }
  })

  it('with nothing locked it is a fresh solve', () => {
    const settings = { ...benchmark.settings, sort: 'area' as const }
    const empty: Layout = {
      sheets: [],
      unplaced: [],
      algorithm: 'strip',
      sort: 'area',
      rotation: true,
      blockGrouping: true,
    }
    const result = resolveRest(empty, benchmark.pieces, benchmark.stock, settings)
    expect(validateLayout(result, benchmark.pieces, benchmark.stock, settings)).toEqual([])
    expect(result.sheets).toHaveLength(2)
  })
})
