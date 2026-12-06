import { describe, expect, it } from 'vitest'
import { allJobs, benchmark, piece, rng, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { DEFAULT_SETTINGS, type Piece, type Settings, type SheetStock, type SortMethod } from '../types'
import type { Item } from './common'
import { fillSkyline, skylinePacker } from './skyline'

const SORTS: SortMethod[] = [
  'area',
  'longest-side',
  'perimeter',
  'width-height',
  'height-width',
  'quantity',
  'input',
]

const base: Settings = { ...DEFAULT_SETTINGS, kerf: 0, edgeTrim: 0, partialCuts: 'any', sort: 'area' }

function item(uid: string, w: number, h: number, canRotate = true): Item {
  return { uid, pieceId: uid.split('#')[0], w, h, canRotate, index: 0, quantity: 1 }
}

const stock = (w: number, h: number): SheetStock => ({ id: 's1', w, h, quantity: null })

function run(pieces: Piece[], stk: SheetStock[], settings: Settings) {
  const layout = skylinePacker.pack(pieces, stk, settings)
  expect(validateLayout(layout, pieces, stk, settings)).toEqual([])
  return layout
}

describe('skyline packer: every job is valid', () => {
  for (const partialCuts of ['any', 'stop'] as const) {
    for (const sort of SORTS) {
      for (const allowRotation of [true, false]) {
        it(`partialCuts=${partialCuts} sort=${sort} rotation=${allowRotation}`, () => {
          for (const job of allJobs) {
            const settings = { ...job.settings, sort, allowRotation, partialCuts }
            const layout = skylinePacker.pack(job.pieces, job.stock, settings)
            expect(layout.algorithm).toBe('skyline')
            expect(validateLayout(layout, job.pieces, job.stock, settings), job.name).toEqual([])
          }
        })
      }
    }
  }

  it('is valid without block grouping too', () => {
    for (const job of allJobs) {
      const settings = { ...job.settings, partialCuts: 'any' as const, blockGrouping: false }
      const layout = skylinePacker.pack(job.pieces, job.stock, settings)
      expect(validateLayout(layout, job.pieces, job.stock, settings), job.name).toEqual([])
    }
  })
})

describe('fillSkyline', () => {
  const area = { x: 0, y: 0, w: 1000, h: 500 }

  it('kerf 0: four quarters fill the sheet exactly; with kerf only one fits', () => {
    const items = [0, 1, 2, 3].map((n) => item(`a#${n}`, 500, 250, false))
    expect(fillSkyline(area, items, base, stock(1000, 500)).placements).toHaveLength(4)
    expect(fillSkyline(area, items, { ...base, kerf: 30 }, stock(1000, 500)).placements).toHaveLength(1)
  })

  it('kerf goes between pieces but not at the far edges', () => {
    const s = { ...base, kerf: 30 }
    const items = [0, 1, 2, 3].map((n) => item(`a#${n}`, 485, 235, false))
    // 485 + 30 + 485 = 1000 and 235 + 30 + 235 = 500: a 2×2 grid touching every edge.
    const r = fillSkyline(area, items, s, stock(1000, 500))
    expect(r.placements).toHaveLength(4)
    const corners = r.placements.map((p) => `${p.x},${p.y}`).sort()
    expect(corners).toEqual(['0,0', '0,265', '515,0', '515,265'])
  })

  it('fills the lowest skyline segment first (top-left in sheet coordinates)', () => {
    const items = [item('a#0', 600, 400, false), item('b#0', 300, 100, false), item('c#0', 300, 100, false)]
    const r = fillSkyline(area, items, base, stock(1000, 500))
    expect(r.placements).toHaveLength(3)
    expect(r.placements.find((p) => p.uid === 'a#0')).toMatchObject({ x: 0, y: 0 })
    // b and c go beside a (y 0, then y 100), not under it.
    expect(r.placements.find((p) => p.uid === 'b#0')).toMatchObject({ x: 600, y: 0 })
    expect(r.placements.find((p) => p.uid === 'c#0')).toMatchObject({ x: 600, y: 100 })
  })

  it('places a piece that only fits rotated, and skips it when it may not rotate', () => {
    const r = fillSkyline(area, [item('a#0', 400, 800, true)], base, stock(1000, 500))
    expect(r.placements).toEqual([{ uid: 'a#0', pieceId: 'a', x: 0, y: 0, w: 800, h: 400, rotated: true }])
    const r2 = fillSkyline(area, [item('a#0', 400, 800, false)], base, stock(1000, 500))
    expect(r2.placements).toEqual([])
  })

  it('respects the usable area offset (edge trim)', () => {
    const a = { x: 50, y: 50, w: 900, h: 400 }
    const r = fillSkyline(a, [item('a#0', 900, 400, false)], base, stock(1000, 500))
    expect(r.placements[0]).toMatchObject({ x: 50, y: 50 })
    expect(r.cutTree).toMatchObject({ x: 50, y: 50, w: 900, h: 400, kind: 'leaf', placementUid: 'a#0' })
  })

  it('recognises a guillotine-cuttable result with a cut tree', () => {
    const items = [0, 1, 2].map((n) => item(`a#${n}`, 200, 200, false))
    const r = fillSkyline(area, items, { ...base, kerf: 30 }, stock(1000, 500))
    expect(r.placements).toHaveLength(3)
    expect(r.cutTree).not.toBeNull()
  })

  it('returns no placements and no tree for an empty area', () => {
    const r = fillSkyline({ x: 0, y: 0, w: 0, h: 0 }, [item('a#0', 1, 1)], base, stock(0, 0))
    expect(r).toEqual({ placements: [], cutTree: null })
  })
})

describe('skyline packer: multi-sheet rules', () => {
  it('respects edge trim', () => {
    const settings = { ...benchmark.settings, partialCuts: 'any' as const, edgeTrim: 100 }
    const l = run(benchmark.pieces, benchmark.stock, settings)
    for (const s of l.sheets)
      for (const p of s.placements) {
        expect(p.x).toBeGreaterThanOrEqual(100)
        expect(p.y).toBeGreaterThanOrEqual(100)
        expect(p.x + p.w).toBeLessThanOrEqual(12100)
        expect(p.y + p.h).toBeLessThanOrEqual(24300)
      }
  })

  it('honours non-rotatable pieces', () => {
    const pieces = [{ ...piece('p1', 800, 300, 6), canRotate: false }, piece('p2', 300, 900, 4)]
    const stk = [sheet('s1', 1000, 2000, null)]
    const l = run(pieces, stk, { ...base, allowRotation: true })
    expect(
      l.sheets
        .flatMap((s) => s.placements)
        .filter((p) => p.pieceId === 'p1')
        .every((p) => !p.rotated),
    ).toBe(true)
  })

  it('rotates a piece that only fits rotated', () => {
    const pieces = [piece('p1', 2000, 1000, 1)]
    const stk = [sheet('s1', 1220, 2440, 1)]
    const l = run(pieces, stk, base)
    expect(l.sheets[0].placements[0].rotated).toBe(true)
    const l2 = run(pieces, stk, { ...base, allowRotation: false })
    expect(l2.unplaced).toHaveLength(1)
  })

  it('sends a piece larger than every sheet to unplaced', () => {
    const pieces = [piece('p1', 3000, 1500, 1), piece('p2', 500, 500, 2)]
    const stk = [sheet('s1', 1220, 2440, null), sheet('s2', 1000, 2000, 2)]
    const l = run(pieces, stk, base)
    expect(l.unplaced).toEqual([{ uid: 'p1#0', pieceId: 'p1' }])
  })

  it('respects inventory limits and unlimited stock', () => {
    const settings = { ...benchmark.settings, partialCuts: 'any' as const }
    const limited = [{ ...benchmark.stock[0], quantity: 1 }]
    const l = run(benchmark.pieces, limited, settings)
    expect(l.sheets).toHaveLength(1)
    expect(l.unplaced.length).toBeGreaterThan(0)

    const unlimited = [{ ...benchmark.stock[0], quantity: null }]
    const big = benchmark.pieces.map((p) => ({ ...p, quantity: p.quantity * 5 }))
    const l2 = run(big, unlimited, settings)
    expect(l2.unplaced).toEqual([])
  })

  it('packs 200 pieces in well under 100 ms', () => {
    const r = rng(42)
    const pieces = Array.from({ length: 20 }, (_, i) =>
      piece(`p${i + 1}`, 50 + Math.floor(r() * 600), 50 + Math.floor(r() * 600), 10),
    )
    const stk = [sheet('s1', 1220, 2440, null)]
    for (const blockGrouping of [false, true]) {
      const settings = {
        ...DEFAULT_SETTINGS,
        partialCuts: 'any' as const,
        sort: 'area' as const,
        blockGrouping,
      }
      skylinePacker.pack(pieces, stk, settings) // warm up
      const t0 = performance.now()
      const l = skylinePacker.pack(pieces, stk, settings)
      const ms = performance.now() - t0
      expect(validateLayout(l, pieces, stk, settings)).toEqual([])
      expect(ms).toBeLessThan(100)
    }
  })
})
