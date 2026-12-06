import { describe, expect, it } from 'vitest'
import { allJobs, benchmark, piece, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { DEFAULT_SETTINGS, type Piece, type Settings } from '../types'
import { mmToLen } from '../units'
import {
  ALL_SORTS,
  layoutSignature,
  planRuns,
  runCandidates,
  runPortfolio,
  runSolveJob,
  selectOptions,
  type SolveMessage,
} from './portfolio'
import { guillotinePacker } from './guillotine'
import { stripPacker } from './strip'

/** A 50-piece mixed job (cabinet parts). */
const mixed50: Piece[] = [
  piece('p1', 720, 560, 6, 'side'),
  piece('p2', 800, 560, 4, 'top'),
  piece('p3', 764, 300, 8, 'shelf'),
  piece('p4', 396, 716, 6, 'door'),
  piece('p5', 150, 560, 10, 'rail'),
  piece('p6', 450, 450, 4),
  piece('p7', 1200, 100, 6, 'plinth'),
  piece('p8', 280, 180, 6),
]

/** A 200-piece job: 15 sizes. */
const mixed200: Piece[] = Array.from({ length: 15 }, (_, i) =>
  piece(
    `p${i + 1}`,
    120 + ((i * 137) % 700),
    80 + ((i * 251) % 560),
    [8, 12, 16, 20][i % 4] - (i === 14 ? 4 : 0),
  ),
)

const stock = [sheet('s1', 1220, 2440, null)]
const settings: Settings = { ...DEFAULT_SETTINGS, kerf: mmToLen(3) }

describe('fixtures', () => {
  it('have 50 and 200 pieces', () => {
    expect(mixed50.reduce((a, p) => a + p.quantity, 0)).toBe(50)
    expect(mixed200.reduce((a, p) => a + p.quantity, 0)).toBe(200)
  })
})

describe('planRuns', () => {
  it('runs every algorithm × sort × rotation × grouping by default', () => {
    const runs = planRuns(benchmark.pieces, benchmark.settings, [stripPacker, guillotinePacker])
    expect(runs.length).toBe(2 * 7 * 2 * 2)
  })

  it('a single sort choice runs only that sort, across all algorithms', () => {
    const runs = planRuns(benchmark.pieces, { ...benchmark.settings, sort: 'perimeter' }, [
      stripPacker,
      guillotinePacker,
    ])
    expect(new Set(runs.map((r) => r.sort))).toEqual(new Set(['perimeter']))
    expect(new Set(runs.map((r) => r.packer.id))).toEqual(new Set(['strip', 'guillotine']))
  })

  it('skips rotation-off when rotation is not allowed, and grouping-off when grouping is off', () => {
    const runs = planRuns(
      benchmark.pieces,
      { ...benchmark.settings, allowRotation: false, blockGrouping: false },
      [stripPacker],
    )
    expect(runs.length).toBe(7)
    expect(runs.every((r) => !r.rotation && !r.blockGrouping)).toBe(true)
  })

  it('skips grouping variants when no piece repeats', () => {
    const runs = planRuns([piece('a', 100, 200, 1), piece('b', 300, 200, 1)], settings, [stripPacker])
    expect(runs.every((r) => !r.blockGrouping)).toBe(true)
    expect(runs.length).toBe(7 * 2)
  })
})

describe('runPortfolio on the benchmark and 20 random jobs', () => {
  for (const job of allJobs) {
    it(`${job.name}: valid, distinct, labelled options`, () => {
      const res = runPortfolio(job.pieces, job.stock, job.settings)
      expect(res.options.length).toBeGreaterThan(0)
      expect(res.options.length).toBeLessThanOrEqual(job.settings.optionsShown)
      for (const o of res.options) {
        expect(validateLayout(o.layout, job.pieces, job.stock, job.settings)).toEqual([])
        expect(o.layout.score).toBeDefined()
        expect(o.stats.sheetsUsed).toBe(o.layout.sheets.length)
      }
      const sigs = res.options.map((o) => layoutSignature(o.layout))
      expect(new Set(sigs).size).toBe(sigs.length)
      // Sorted best first, and the first is labelled.
      for (let i = 1; i < res.options.length; i++)
        expect(res.options[i - 1].layout.score!.total).toBeGreaterThanOrEqual(
          res.options[i].layout.score!.total,
        )
      expect(res.options[0].labels).toContain('Best score')
      const labels = res.options.flatMap((o) => o.labels)
      // Every standout is shown unless the slots ran out.
      const full = res.options.length === job.settings.optionsShown
      for (const l of ['Best utilization', 'Fewest cuts', 'Best offcuts'] as const)
        expect(full || labels.includes(l)).toBe(true)
      // Each label belongs to exactly one option.
      expect(new Set(labels).size).toBe(labels.length)
    })
  }

  it('respects optionsShown (1 and 6)', () => {
    const one = runPortfolio(benchmark.pieces, benchmark.stock, { ...benchmark.settings, optionsShown: 1 })
    expect(one.options.length).toBe(1)
    expect(one.options[0].labels).toContain('Best score')
    const six = runPortfolio(mixed50, stock, { ...settings, optionsShown: 6 })
    expect(six.options.length).toBe(6)
  })

  it('a single sort choice: every option uses that sort', () => {
    const res = runPortfolio(benchmark.pieces, benchmark.stock, {
      ...benchmark.settings,
      sort: 'width-height',
    })
    expect(res.options.every((o) => o.layout.sort === 'width-height')).toBe(true)
    expect(res.runs).toBe(2 * 2 * 2)
  })

  it('reports progress from 0 to 1', () => {
    const seen: number[] = []
    runPortfolio(benchmark.pieces, benchmark.stock, benchmark.settings, (p) => seen.push(p))
    expect(seen.length).toBeGreaterThan(10)
    expect(seen[seen.length - 1]).toBe(1)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
  })
})

describe('near-duplicates and selection', () => {
  it('candidates have unique signatures (near-duplicates dropped)', () => {
    const cands = runCandidates(mixed50, stock, settings)
    const sigs = cands.map((c) => c.signature)
    expect(new Set(sigs).size).toBe(sigs.length)
    expect(cands.length).toBeLessThan(planRuns(mixed50, settings, [stripPacker, guillotinePacker]).length)
  })

  it('options place every piece when that is possible', () => {
    const res = runPortfolio(mixed50, stock, settings)
    expect(res.options.every((o) => o.layout.unplaced.length === 0)).toBe(true)
  })

  it('a layout with unplaced pieces never ranks above one that places all', () => {
    const cands = runCandidates(mixed50, stock, settings)
    const full = cands[0]
    const partial = {
      ...full,
      signature: 'partial',
      details: {
        ...full.details,
        unplaced: 1,
        breakdown: { ...full.details.breakdown, total: full.details.breakdown.total - 1000, utilization: 1 },
      },
    }
    const opts = selectOptions([full, partial], settings)
    expect(opts[0].layout).toBe(full.layout)
    expect(opts.find((o) => o.labels.includes('Best utilization'))?.layout).toBe(full.layout)
  })
})

describe('timing (portfolio only, no improvement)', () => {
  it('50 mixed pieces < 1000 ms', () => {
    runPortfolio(mixed50, stock, settings) // warm-up (JIT)
    const t = performance.now()
    const res = runPortfolio(mixed50, stock, settings)
    const ms = performance.now() - t
    console.log(`portfolio 50 pieces: ${res.runs} runs, ${ms.toFixed(0)} ms`)
    expect(ms).toBeLessThan(1000)
  })

  it('200 pieces < 3000 ms', () => {
    const t = performance.now()
    const res = runPortfolio(mixed200, stock, settings)
    const ms = performance.now() - t
    console.log(`portfolio 200 pieces: ${res.runs} runs, ${ms.toFixed(0)} ms`)
    expect(ms).toBeLessThan(3000)
  })

  it('benchmark', () => {
    const t = performance.now()
    const res = runPortfolio(benchmark.pieces, benchmark.stock, benchmark.settings)
    const ms = performance.now() - t
    console.log(
      `portfolio benchmark: ${res.runs} runs, ${res.distinct} distinct, ${ms.toFixed(0)} ms; ` +
        res.options
          .map(
            (o) =>
              `[${o.labels.join('/')}] ${o.layout.algorithm}/${o.layout.sort} ${(o.stats.utilization * 100).toFixed(1)}% ` +
              `${o.stats.sheetsUsed} sheets ${o.stats.cutCount} cuts total ${o.layout.score!.total.toFixed(4)}`,
          )
          .join('; '),
    )
  })
})

describe('runSolveJob', () => {
  it('emits progress, a result, then done (no improvement)', () => {
    const msgs: SolveMessage[] = []
    runSolveJob(
      { pieces: benchmark.pieces, stock: benchmark.stock, settings: { ...benchmark.settings, improveMs: 0 } },
      (m) => msgs.push(m),
    )
    const types = msgs.map((m) => m.type)
    expect(types[0]).toBe('progress')
    expect(types).toContain('result')
    expect(types[types.length - 1]).toBe('done')
    expect(types).not.toContain('improved')
  })

  it('runs the improvement pass and only posts improved options that validate', () => {
    const msgs: SolveMessage[] = []
    const s = { ...settings, improveMs: 300 }
    runSolveJob({ pieces: mixed50, stock, settings: s }, (m) => msgs.push(m))
    const types = msgs.map((m) => m.type)
    expect(types).toContain('result')
    expect(msgs.some((m) => m.type === 'progress' && m.phase === 'improve')).toBe(true)
    expect(types[types.length - 1]).toBe('done')
    const first = msgs.find((m) => m.type === 'result')!
    const improved = msgs.find((m) => m.type === 'improved')
    if (improved && improved.type === 'improved' && first.type === 'result') {
      expect(improved.result.options[0].layout.score!.total).toBeGreaterThan(
        first.result.options[0].layout.score!.total,
      )
      for (const o of improved.result.options) expect(validateLayout(o.layout, mixed50, stock, s)).toEqual([])
    }
  })

  it('reports errors instead of throwing', () => {
    const msgs: SolveMessage[] = []
    runSolveJob({ pieces: null as unknown as Piece[], stock, settings }, (m) => msgs.push(m))
    expect(msgs[msgs.length - 1].type).toBe('error')
  })
})

describe('ALL_SORTS', () => {
  it('has the 7 sort methods', () => expect(ALL_SORTS.length).toBe(7))
})
