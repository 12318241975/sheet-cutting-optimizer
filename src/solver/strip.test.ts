import { describe, expect, it } from 'vitest'
import { allJobs, benchmark, piece, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import {
  DEFAULT_SETTINGS,
  type CutNode,
  type Piece,
  type Settings,
  type SheetStock,
  type SortMethod,
} from '../types'
import { expandItems, sortItems } from './common'
import { fillStrip, stripPacker } from './strip'

const SORTS: SortMethod[] = [
  'area',
  'longest-side',
  'perimeter',
  'width-height',
  'height-width',
  'quantity',
  'input',
]

const base: Settings = { ...DEFAULT_SETTINGS, kerf: 30, edgeTrim: 0, blockGrouping: false, sort: 'area' }

function run(pieces: Piece[], stock: SheetStock[], settings: Settings) {
  const layout = stripPacker.pack(pieces, stock, settings)
  expect(validateLayout(layout, pieces, stock, settings)).toEqual([])
  return layout
}

function leaves(n: CutNode): CutNode[] {
  return n.kind === 'leaf' ? [n] : [...leaves(n.children[0]), ...leaves(n.children[1])]
}

function countCuts(n: CutNode | null): number {
  if (!n || n.kind === 'leaf') return 0
  return 1 + countCuts(n.children[0]) + countCuts(n.children[1])
}

describe('stripPacker on every fixture job', () => {
  for (const blockGrouping of [false, true]) {
    for (const sort of SORTS) {
      for (const allowRotation of [true, false]) {
        it(`grouping=${blockGrouping} sort=${sort} rotation=${allowRotation}`, () => {
          for (const job of allJobs) {
            const settings = { ...job.settings, sort, allowRotation, blockGrouping }
            const layout = stripPacker.pack(job.pieces, job.stock, settings)
            expect(validateLayout(layout, job.pieces, job.stock, settings), job.name).toEqual([])
            expect(layout.algorithm).toBe('strip')
          }
        })
      }
    }
  }
})

describe('fillStrip', () => {
  it('puts identical pieces side by side in one strip', () => {
    const pieces = [piece('p1', 300, 200, 3)]
    const l = run(pieces, [sheet('s1', 1000, 1000, 1)], base)
    const ps = l.sheets[0].placements
    expect(ps).toHaveLength(3)
    const sameRow = ps.every((p) => p.y === ps[0].y)
    const sameCol = ps.every((p) => p.x === ps[0].x)
    expect(sameRow || sameCol).toBe(true)
  })

  it('stacks smaller pieces in a column of a tall strip', () => {
    // Without stacking only 4 spacers fit beside the 300x300 piece.
    const pieces: Piece[] = [piece('p1', 300, 300, 1), { ...piece('p2', 150, 75, 9), canRotate: false }]
    const settings = { ...base, kerf: 0 }
    const l = run(pieces, [sheet('s1', 1000, 300, 1)], settings)
    expect(l.unplaced).toEqual([])
    expect(l.sheets[0].placements).toHaveLength(10)
  })

  it('stacks 150x75 spacers three high in a 300 high strip with kerf', () => {
    // Beside the 300x300 piece there is room for 6 columns of 150; only stacking 3 high fits all 18.
    const pieces: Piece[] = [piece('p1', 300, 300, 1), { ...piece('p2', 150, 75, 18), canRotate: false }]
    const l = run(pieces, [sheet('s1', 1220, 300, 1)], { ...base, kerf: 30 })
    expect(l.unplaced).toEqual([])
    expect(l.sheets[0].placements).toHaveLength(19)
  })

  it('tiles exactly with kerf 0 and needs no cut at the panel edges', () => {
    const pieces = [piece('p1', 500, 500, 4)]
    const l = run(pieces, [sheet('s1', 1000, 1000, 1)], { ...base, kerf: 0 })
    expect(l.sheets).toHaveLength(1)
    expect(l.unplaced).toEqual([])
    const tree = l.sheets[0].cutTree!
    expect(leaves(tree).every((n) => n.kind === 'leaf' && n.placementUid !== undefined)).toBe(true)
    expect(countCuts(tree)).toBe(3)
  })

  it('a single piece filling the area is a bare leaf', () => {
    const pieces = [piece('p1', 1000, 1000, 1)]
    const l = run(pieces, [sheet('s1', 1020, 1020, 1)], { ...base, edgeTrim: 100 })
    expect(l.sheets[0].cutTree).toEqual({
      kind: 'leaf',
      x: 100,
      y: 100,
      w: 10000,
      h: 10000,
      placementUid: 'p1#0',
    })
  })

  it('respects edge trim', () => {
    const pieces = [piece('p1', 400, 300, 10)]
    const settings = { ...base, edgeTrim: 100 }
    const l = run(pieces, [sheet('s1', 1220, 2440, null)], settings)
    for (const s of l.sheets) for (const p of s.placements) expect(p.x).toBeGreaterThanOrEqual(100)
  })

  it('makes a zero-size leaf when the kerf eats the rest', () => {
    const pieces: Piece[] = [{ ...piece('p1', 498, 1000, 2), canRotate: false }]
    const l = run(pieces, [sheet('s1', 1000, 1000, 1)], { ...base, kerf: 30 })
    expect(l.sheets[0].placements).toHaveLength(2)
    expect(leaves(l.sheets[0].cutTree!).some((n) => n.w === 0 || n.h === 0)).toBe(true)
  })

  it('rotates pieces that only fit rotated, and not when rotation is off', () => {
    const pieces = [piece('p1', 1500, 800, 1)]
    const stock = [sheet('s1', 1000, 2000, 1)]
    const l = run(pieces, stock, base)
    expect(l.sheets[0].placements[0].rotated).toBe(true)
    const l2 = run(pieces, stock, { ...base, allowRotation: false })
    expect(l2.unplaced).toHaveLength(1)
    const l3 = run([{ ...pieces[0], canRotate: false }], stock, base)
    expect(l3.unplaced).toHaveLength(1)
  })

  it('never rotates non-rotatable pieces', () => {
    const pieces: Piece[] = [{ ...piece('p1', 700, 200, 8), canRotate: false }, piece('p2', 300, 100, 5)]
    const l = run(pieces, [sheet('s1', 1220, 2440, null)], base)
    for (const s of l.sheets)
      for (const p of s.placements) if (p.pieceId === 'p1') expect(p.rotated).toBe(false)
  })

  it('sends a piece larger than every sheet to unplaced', () => {
    const pieces = [piece('p1', 3000, 1500, 1), piece('p2', 500, 500, 2)]
    const l = run(pieces, [sheet('s1', 1220, 2440, null)], base)
    expect(l.unplaced.map((u) => u.uid)).toEqual(['p1#0'])
    expect(l.sheets).toHaveLength(1)
  })

  it('uses as many sheets as needed with unlimited stock', () => {
    const pieces = [piece('p1', 600, 1200, 20)]
    const l = run(pieces, [sheet('s1', 1220, 2440, null)], base)
    expect(l.unplaced).toEqual([])
    expect(l.sheets).toHaveLength(5)
  })

  it('respects inventory limits', () => {
    const pieces = [piece('p1', 600, 1200, 20)]
    const l = run(pieces, [sheet('s1', 1220, 2440, 2)], base)
    expect(l.sheets).toHaveLength(2)
    expect(l.unplaced).toHaveLength(12)
  })

  it('returns nothing for an empty item list', () => {
    expect(fillStrip({ x: 0, y: 0, w: 100, h: 100 }, [], base, sheet('s1', 10, 10, 1))).toEqual({
      placements: [],
      cutTree: null,
    })
  })

  it('fills a sheet from pre-sorted items directly', () => {
    const items = sortItems(expandItems(benchmark.pieces, benchmark.settings), 'area')
    const area = { x: 0, y: 0, w: 12200, h: 24400 }
    const r = fillStrip(area, items, benchmark.settings, benchmark.stock[0])
    expect(r.placements.length).toBeGreaterThan(0)
    expect(r.cutTree).not.toBeNull()
  })
})

describe('benchmark', () => {
  it('reports utilization', () => {
    for (const blockGrouping of [false, true]) {
      const settings = { ...benchmark.settings, sort: 'area' as const, blockGrouping }
      const l = run(benchmark.pieces, benchmark.stock, settings)
      const placed = l.sheets.reduce((a, s) => a + s.placements.reduce((b, p) => b + p.w * p.h, 0), 0)
      const used = l.sheets.reduce((a, s) => a + s.w * s.h, 0)
      const cuts = l.sheets.reduce((a, s) => a + countCuts(s.cutTree), 0)
      console.log(
        `benchmark strip grouping=${blockGrouping}: utilization ${((placed / used) * 100).toFixed(1)}%, ` +
          `sheets ${l.sheets.length}, cuts ${cuts}, unplaced ${l.unplaced.length}`,
      )
      expect(l.unplaced).toEqual([])
      expect(l.sheets).toHaveLength(2)
    }
  })
})
