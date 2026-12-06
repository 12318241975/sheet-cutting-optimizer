import { describe, expect, it } from 'vitest'
import { allJobs, benchmark, piece, rng, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { DEFAULT_SETTINGS, type CutNode, type Layout, type Settings, type SortMethod } from '../types'
import type { Item } from './common'
import { fillGuillotine, guillotinePacker } from './guillotine'

const SORTS: SortMethod[] = [
  'area',
  'longest-side',
  'perimeter',
  'width-height',
  'height-width',
  'quantity',
  'input',
]

const base: Settings = { ...DEFAULT_SETTINGS, kerf: 0, edgeTrim: 0 }

function item(uid: string, w: number, h: number, canRotate = true): Item {
  return { uid, pieceId: uid.split('#')[0], w, h, canRotate, index: 0, quantity: 1 }
}

const stock = (w: number, h: number) => ({ id: 's1', w, h, quantity: null })

function countCuts(n: CutNode | null): number {
  if (!n || n.kind === 'leaf') return 0
  return 1 + countCuts(n.children[0]) + countCuts(n.children[1])
}

function stats(l: Layout) {
  const placed = l.sheets.reduce((a, s) => a + s.placements.reduce((b, p) => b + p.w * p.h, 0), 0)
  const used = l.sheets.reduce((a, s) => a + s.w * s.h, 0)
  return {
    utilization: placed / used,
    sheets: l.sheets.length,
    cuts: l.sheets.reduce((a, s) => a + countCuts(s.cutTree), 0),
  }
}

describe('guillotine packer: every job is valid', () => {
  for (const sort of SORTS) {
    for (const allowRotation of [true, false]) {
      it(`sort=${sort} rotation=${allowRotation}`, () => {
        for (const job of allJobs) {
          const settings = { ...job.settings, sort, allowRotation }
          const layout = guillotinePacker.pack(job.pieces, job.stock, settings)
          expect(layout.algorithm).toBe('guillotine')
          expect(validateLayout(layout, job.pieces, job.stock, settings), job.name).toEqual([])
        }
      })
    }
  }

  it('reports the benchmark result (area sort)', () => {
    const settings = { ...benchmark.settings, sort: 'area' as const }
    const l = guillotinePacker.pack(benchmark.pieces, benchmark.stock, settings)
    const s = stats(l)
    console.log(
      `benchmark guillotine/area: utilization ${(s.utilization * 100).toFixed(2)}%, ` +
        `sheets ${s.sheets}, cuts ${s.cuts}, unplaced ${l.unplaced.length}`,
    )
    expect(l.unplaced).toEqual([])
    expect(s.sheets).toBeLessThanOrEqual(2)
  })
})

describe('fillGuillotine', () => {
  const area = { x: 0, y: 0, w: 1000, h: 500 }

  it('SLAS: short leftover width → horizontal first cut, bottom offcut stays whole', () => {
    const r = fillGuillotine(area, [item('a#0', 700, 100, false)], base, stock(1000, 500))
    const t = r.cutTree!
    expect(t.kind).toBe('split')
    if (t.kind !== 'split') return
    expect(t.dir).toBe('h')
    expect(t.at).toBe(100)
    expect(t.children[1]).toEqual({ kind: 'leaf', x: 0, y: 100, w: 1000, h: 400 })
  })

  it('SLAS: short leftover height → vertical first cut, right offcut stays whole', () => {
    const r = fillGuillotine(area, [item('a#0', 300, 450, false)], base, stock(1000, 500))
    const t = r.cutTree!
    if (t.kind !== 'split') throw new Error('expected split')
    expect(t.dir).toBe('v')
    expect(t.at).toBe(300)
    expect(t.children[1]).toEqual({ kind: 'leaf', x: 300, y: 0, w: 700, h: 500 })
  })

  it('makes no cut where the piece already reaches the panel edge', () => {
    const r = fillGuillotine(area, [item('a#0', 1000, 500)], base, stock(1000, 500))
    expect(r.cutTree).toEqual({ kind: 'leaf', x: 0, y: 0, w: 1000, h: 500, placementUid: 'a#0' })
    const r2 = fillGuillotine(area, [item('a#0', 1000, 200)], base, stock(1000, 500))
    expect(countCuts(r2.cutTree)).toBe(1)
  })

  it('leaves a zero-size far child when the leftover is narrower than the kerf', () => {
    const s = { ...base, kerf: 30 }
    const r = fillGuillotine(area, [item('a#0', 990, 500)], s, stock(1000, 500))
    const t = r.cutTree!
    if (t.kind !== 'split') throw new Error('expected split')
    expect(t.at).toBe(990)
    expect(t.children[1]).toMatchObject({ kind: 'leaf', x: 1000, w: 0 })
  })

  it('kerf 0: four quarters fill the sheet exactly; with kerf only one fits', () => {
    const items = [0, 1, 2, 3].map((n) => item(`a#${n}`, 500, 250, false))
    expect(fillGuillotine(area, items, base, stock(1000, 500)).placements).toHaveLength(4)
    expect(fillGuillotine(area, items, { ...base, kerf: 30 }, stock(1000, 500)).placements).toHaveLength(1)
  })

  it('places a piece that only fits rotated, and skips it when it may not rotate', () => {
    const r = fillGuillotine(area, [item('a#0', 400, 800, true)], base, stock(1000, 500))
    expect(r.placements).toEqual([{ uid: 'a#0', pieceId: 'a', x: 0, y: 0, w: 800, h: 400, rotated: true }])
    const r2 = fillGuillotine(area, [item('a#0', 400, 800, false)], base, stock(1000, 500))
    expect(r2.placements).toEqual([])
  })

  it('collects pieces toward the top-left corner, leftovers along the edges', () => {
    const items = [0, 1, 2].map((n) => item(`a#${n}`, 200, 200, false))
    const r = fillGuillotine(area, items, base, stock(1000, 500))
    expect(r.placements).toHaveLength(3)
    expect(r.placements[0]).toMatchObject({ x: 0, y: 0 })
    const leftovers: CutNode[] = []
    const walk = (n: CutNode) => {
      if (n.kind === 'split') n.children.forEach(walk)
      else if (n.placementUid === undefined && n.w > 0 && n.h > 0) leftovers.push(n)
    }
    walk(r.cutTree!)
    for (const l of leftovers)
      expect(l.x === 0 || l.y === 0 || l.x + l.w === 1000 || l.y + l.h === 500).toBe(true)
  })
})

describe('guillotine packer: multi-sheet rules', () => {
  it('respects edge trim', () => {
    const settings = { ...benchmark.settings, edgeTrim: 100, sort: 'area' as const }
    const l = guillotinePacker.pack(benchmark.pieces, benchmark.stock, settings)
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, settings)).toEqual([])
    for (const s of l.sheets) expect(s.cutTree).toMatchObject({ x: 100, y: 100, w: 12000, h: 24200 })
  })

  it('honours non-rotatable pieces', () => {
    const pieces = [{ ...piece('p1', 800, 300, 6), canRotate: false }]
    const stk = [sheet('s1', 1000, 2000, null)]
    const settings = { ...base, allowRotation: true }
    const l = guillotinePacker.pack(pieces, stk, settings)
    expect(validateLayout(l, pieces, stk, settings)).toEqual([])
    expect(l.sheets.flatMap((s) => s.placements).every((p) => !p.rotated)).toBe(true)
  })

  it('sends a piece larger than every sheet to unplaced', () => {
    const pieces = [piece('p1', 3000, 1500, 1), piece('p2', 500, 500, 2)]
    const stk = [sheet('s1', 1220, 2440, null), sheet('s2', 1000, 2000, 2)]
    const l = guillotinePacker.pack(pieces, stk, base)
    expect(validateLayout(l, pieces, stk, base)).toEqual([])
    expect(l.unplaced).toEqual([{ uid: 'p1#0', pieceId: 'p1' }])
  })

  it('respects inventory limits and unlimited stock', () => {
    const limited = [{ ...benchmark.stock[0], quantity: 1 }]
    const l = guillotinePacker.pack(benchmark.pieces, limited, benchmark.settings)
    expect(validateLayout(l, benchmark.pieces, limited, benchmark.settings)).toEqual([])
    expect(l.sheets).toHaveLength(1)
    expect(l.unplaced.length).toBeGreaterThan(0)

    const unlimited = [{ ...benchmark.stock[0], quantity: null }]
    const big = benchmark.pieces.map((p) => ({ ...p, quantity: p.quantity * 5 }))
    const l2 = guillotinePacker.pack(big, unlimited, benchmark.settings)
    expect(validateLayout(l2, big, unlimited, benchmark.settings)).toEqual([])
    expect(l2.unplaced).toEqual([])
  })

  it('packs 200 pieces in well under 100 ms', () => {
    const r = rng(42)
    const pieces = Array.from({ length: 20 }, (_, i) =>
      piece(`p${i + 1}`, 50 + Math.floor(r() * 600), 50 + Math.floor(r() * 600), 10),
    )
    const stk = [sheet('s1', 1220, 2440, null)]
    const settings = { ...DEFAULT_SETTINGS, sort: 'area' as const }
    guillotinePacker.pack(pieces, stk, settings) // warm up
    const t0 = performance.now()
    const l = guillotinePacker.pack(pieces, stk, settings)
    const ms = performance.now() - t0
    expect(validateLayout(l, pieces, stk, settings)).toEqual([])
    expect(ms).toBeLessThan(100)
  })
})
