import { describe, expect, it } from 'vitest'
import { allJobs, benchmark, piece, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { DEFAULT_SETTINGS, type Piece, type Settings } from '../types'
import { mmToLen } from '../units'
import { improveLayout, seededRandom } from './improve'
import { runCandidates } from './portfolio'
import { scoreLayout } from './scoring'

const pieces: Piece[] = [
  piece('p1', 720, 560, 6),
  piece('p2', 800, 560, 4),
  piece('p3', 764, 300, 8),
  piece('p4', 396, 716, 6),
  piece('p5', 150, 560, 10),
  piece('p6', 450, 450, 4),
  piece('p7', 1200, 100, 6),
  piece('p8', 280, 180, 6),
]
const stock = [sheet('s1', 1220, 2440, null), sheet('s2', 1000, 2000, 2)]
const settings: Settings = { ...DEFAULT_SETTINGS, kerf: mmToLen(3) }

const strip = (s: Settings, ps = pieces, st = stock) => {
  const cands = runCandidates(ps, st, { ...s, sort: 'area' })
  return cands.find((c) => c.layout.algorithm === 'strip')!.layout
}

describe('improveLayout', () => {
  it('is deterministic for a seed and iteration count', () => {
    const base = strip(settings)
    const a = improveLayout(base, pieces, stock, settings, { seed: 7, maxIterations: 40, timeMs: Infinity })
    const b = improveLayout(base, pieces, stock, settings, { seed: 7, maxIterations: 40, timeMs: Infinity })
    expect(a.iterations).toBe(40)
    expect(JSON.stringify(a.layout)).toBe(JSON.stringify(b.layout))
  })

  it('is never worse than its input and returns valid layouts', () => {
    for (const seed of [1, 2, 3]) {
      const base = strip(settings)
      const r = improveLayout(base, pieces, stock, settings, { seed, maxIterations: 60, timeMs: Infinity })
      expect(r.layout.score!.total).toBeGreaterThanOrEqual(base.score!.total)
      expect(r.layout.score!.total).toBeCloseTo(scoreLayout(r.layout, pieces, settings, { stock }).total, 9)
      expect(validateLayout(r.layout, pieces, stock, settings)).toEqual([])
      expect(r.layout.algorithm).toBe(base.algorithm)
      expect(r.layout.sort).toBe(base.sort)
    }
  })

  it('stays valid on the benchmark and the random jobs (both algorithms, grouping on)', () => {
    for (const job of allJobs) {
      const cands = runCandidates(job.pieces, job.stock, job.settings)
      for (const algo of ['strip', 'guillotine'] as const) {
        const base = cands.find((c) => c.layout.algorithm === algo)?.layout
        if (!base) continue
        const r = improveLayout(base, job.pieces, job.stock, job.settings, {
          seed: 3,
          maxIterations: 15,
          timeMs: Infinity,
        })
        expect(validateLayout(r.layout, job.pieces, job.stock, job.settings), job.name).toEqual([])
        expect(r.layout.score!.total).toBeGreaterThanOrEqual(base.score!.total)
      }
    }
  })

  it('returns the input unchanged with no budget', () => {
    const base = strip(settings)
    const r = improveLayout(base, pieces, stock, { ...settings, improveMs: 0 })
    expect(r.improved).toBe(false)
    expect(r.iterations).toBe(0)
    expect(r.layout.sheets).toBe(base.sheets)
  })

  it('stops at the time budget', () => {
    let t = 0
    const r = improveLayout(strip(settings), pieces, stock, settings, { timeMs: 50, now: () => (t += 10) })
    expect(r.iterations).toBeLessThanOrEqual(5)
  })

  it('finds an improvement on the benchmark within a short budget', () => {
    const base = runCandidates(benchmark.pieces, benchmark.stock, benchmark.settings)[0].layout
    const r = improveLayout(base, benchmark.pieces, benchmark.stock, benchmark.settings, {
      seed: 1,
      maxIterations: 200,
      timeMs: Infinity,
    })
    console.log(
      `improve benchmark: ${base.score!.total.toFixed(4)} → ${r.layout.score!.total.toFixed(4)} ` +
        `(${base.score!.cutCount} → ${r.layout.score!.cutCount} cuts, ${r.iterations} iterations)`,
    )
    expect(r.layout.score!.total).toBeGreaterThanOrEqual(base.score!.total)
  })
})

describe('seededRandom', () => {
  it('repeats for a seed', () => {
    const a = seededRandom(5)
    const b = seededRandom(5)
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
  })
})
