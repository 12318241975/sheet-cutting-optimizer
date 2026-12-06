import { describe, expect, it } from 'vitest'
import { allJobs, benchmark, piece, randomJob, randomJobs, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { fitsPartialLevel } from '../cutTree'
import { DEFAULT_SETTINGS, type Layout, type Piece, type Settings } from '../types'
import { mmToLen } from '../units'
import {
  ALL_SORTS,
  isNearDuplicate,
  movedShare,
  planRuns,
  runCandidates,
  runPortfolio,
  runSolveJob,
  selectOptions,
  toCandidate,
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

describe('partial cuts levels on the benchmark', () => {
  it('utilization never drops as the level loosens (Off → Stop cuts → Any)', () => {
    let prev: { unplaced: number; best: number } | null = null
    for (const level of ['off', 'stop', 'any'] as const) {
      const settings: Settings = { ...benchmark.settings, partialCuts: level }
      const res = runPortfolio(benchmark.pieces, benchmark.stock, settings)
      expect(res.options.length).toBeGreaterThan(0)
      for (const o of res.options) {
        expect(validateLayout(o.layout, benchmark.pieces, benchmark.stock, settings)).toEqual([])
        // No option needs more than the level allows.
        expect(fitsPartialLevel(o.layout, settings)).toBe(true)
      }
      // The best guillotine option is shown whenever another option needs partial cuts.
      const guillotine = (l: Layout) => fitsPartialLevel(l, { ...settings, partialCuts: 'off' })
      if (res.options.some((o) => !guillotine(o.layout)))
        expect(res.options.some((o) => guillotine(o.layout))).toBe(true)
      const unplaced = res.options[0].layout.unplaced.length
      const best = Math.max(...res.options.map((o) => o.stats.utilization))
      if (prev) {
        expect(unplaced).toBeLessThanOrEqual(prev.unplaced)
        if (unplaced === prev.unplaced) expect(best).toBeGreaterThanOrEqual(prev.best - 1e-12)
      }
      prev = { unplaced, best }
    }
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
      for (let i = 0; i < res.options.length; i++)
        for (let j = i + 1; j < res.options.length; j++)
          expect(isNearDuplicate(res.options[i].layout, res.options[j].layout)).toBe(false)
      // Every option places as many pieces as the best one.
      for (const o of res.options)
        expect(o.layout.unplaced.length).toBe(res.options[0].layout.unplaced.length)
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

/** Root cut direction of every sheet, sorted with its stock id. */
const rootDirs = (l: Layout) =>
  l.sheets
    .map((s) => `${s.stockId}:${s.cutTree?.kind === 'split' ? s.cutTree.dir : '-'}`)
    .sort()
    .join(',')

/** Share of placements (stock, piece, position, size) of `a` with no match in `b`. */
function absMovedShare(a: Layout, b: Layout): number {
  const keys = (l: Layout) =>
    l.sheets.flatMap((s) => s.placements.map((p) => `${s.stockId}|${p.pieceId}|${p.x}|${p.y}|${p.w}|${p.h}`))
  const left = new Map<string, number>()
  for (const k of keys(b)) left.set(k, (left.get(k) ?? 0) + 1)
  const ka = keys(a)
  let same = 0
  for (const k of ka) {
    const n = left.get(k) ?? 0
    if (n > 0) {
      same++
      left.set(k, n - 1)
    }
  }
  return ka.length > 0 ? 1 - same / ka.length : 0
}

/** Options differ visibly: another first-cut direction, or ≥ 30% of pieces elsewhere. */
function expectVisiblyDistinct(layouts: Layout[]) {
  for (let i = 0; i < layouts.length; i++)
    for (let j = i + 1; j < layouts.length; j++) {
      const a = layouts[i]
      const b = layouts[j]
      const visible = rootDirs(a) !== rootDirs(b) || Math.max(absMovedShare(a, b), absMovedShare(b, a)) >= 0.3
      expect(visible, `options ${i + 1} and ${j + 1} are near-copies`).toBe(true)
    }
}

const exampleJob = {
  pieces: [piece('p1', 600, 400, 4), piece('p2', 300, 300, 10), piece('p3', 150, 75, 24)],
  stock: [sheet('s1', 1220, 2440, 3), sheet('s2', 1000, 2000, null)],
  settings: { ...DEFAULT_SETTINGS, kerf: mmToLen(3) },
}

describe('near-duplicates and selection', () => {
  it('no two candidates are near-duplicates (they are dropped)', () => {
    const cands = runCandidates(mixed50, stock, settings)
    for (let i = 0; i < cands.length; i++)
      for (let j = i + 1; j < cands.length; j++)
        expect(isNearDuplicate(cands[i].layout, cands[j].layout)).toBe(false)
    expect(cands.length).toBeLessThan(planRuns(mixed50, settings, [stripPacker, guillotinePacker]).length)
  })

  it('a copy with one more cut and 0.02 points more utilization is a near-duplicate', () => {
    const [c] = runCandidates(benchmark.pieces, benchmark.stock, benchmark.settings)
    const bd = c.details.breakdown
    // 84.49% vs 84.51% used to land in different 1% buckets.
    const copy = {
      ...c,
      signature: 'copy',
      layout: {
        ...c.layout,
        score: { ...bd, cutCount: bd.cutCount + 1, utilization: bd.utilization + 0.0002 },
      },
      details: {
        ...c.details,
        breakdown: {
          ...bd,
          cutCount: bd.cutCount + 1,
          utilization: bd.utilization + 0.0002,
          total: bd.total - 1e-4,
        },
      },
    }
    expect(isNearDuplicate(c.layout, copy.layout)).toBe(true)
    expect(selectOptions([c, copy], { ...benchmark.settings, optionsShown: 3 }).length).toBe(1)
  })

  it('the same strips in another order, or the same layout with sheets swapped, are near-duplicates', () => {
    const { pieces, stock: st, settings: s } = benchmark
    const pack = (sort: 'area' | 'longest-side') =>
      toCandidate(
        stripPacker.pack(pieces, st, { ...s, sort, blockGrouping: true, allowRotation: false }),
        pieces,
        st,
        s,
      ).layout
    const a = pack('area')
    const b = pack('longest-side')
    expect(rootDirs(a)).toBe(rootDirs(b))
    // Different absolute positions, but the same strips.
    expect(absMovedShare(a, b)).toBeGreaterThan(0.3)
    expect(movedShare(a, b)).toBe(0)
    expect(isNearDuplicate(a, b)).toBe(true)
    const swapped = { ...a, sheets: [...a.sheets].reverse() }
    expect(movedShare(a, swapped)).toBe(0)
  })

  it('fills slots only with options that place the most pieces (random-1003, 6 options)', () => {
    const job = randomJobs[3]
    const res = runPortfolio(job.pieces, job.stock, { ...job.settings, optionsShown: 6 })
    const best = res.options[0].layout.unplaced.length
    for (const o of res.options) expect(o.layout.unplaced.length).toBe(best)
  })

  it('the top option is within 1 point of the best utilization (mixed stock, seed 1304)', () => {
    const job = randomJob(1304)
    const cands = runCandidates(job.pieces, job.stock, job.settings)
    const pool = cands.filter((c) => c.details.unplaced === cands[0].details.unplaced)
    const maxU = Math.max(...pool.map((c) => c.details.breakdown.utilization))
    expect(cands[0].details.breakdown.utilization).toBeGreaterThanOrEqual(maxU - 0.01)
  })

  it('the 3 benchmark options differ visibly', () => {
    const res = runPortfolio(benchmark.pieces, benchmark.stock, benchmark.settings)
    expect(res.options.length).toBe(3)
    expectVisiblyDistinct(res.options.map((o) => o.layout))
  })

  it('the example job options differ visibly', () => {
    const res = runPortfolio(exampleJob.pieces, exampleJob.stock, exampleJob.settings)
    expect(res.options.length).toBeGreaterThan(1)
    expectVisiblyDistinct(res.options.map((o) => o.layout))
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
