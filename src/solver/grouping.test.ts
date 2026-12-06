import { describe, expect, it } from 'vitest'
import { benchmark, piece, sheet } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { DEFAULT_SETTINGS, type CutNode, type Piece, type Settings } from '../types'
import { expandItems, fitsIn, packSheets, place, sortItems, type FillSheet, type Item } from './common'
import { blockTree, expandBlock, makeBlocks, withBlockGrouping } from './grouping'
import { fillStrip } from './strip'

const base: Settings = { ...DEFAULT_SETTINGS, kerf: 30, edgeTrim: 0, blockGrouping: true, sort: 'area' }

function itemsOf(pieces: Piece[], settings: Settings): Item[] {
  return sortItems(expandItems(pieces, settings), 'area')
}

function leaves(n: CutNode): CutNode[] {
  return n.kind === 'leaf' ? [n] : [...leaves(n.children[0]), ...leaves(n.children[1])]
}

describe('makeBlocks', () => {
  const area = { x: 0, y: 0, w: 12200, h: 24400 }

  it('merges identical items into compact rectangular blocks covering every item once', () => {
    const items = itemsOf([piece('p3', 150, 75, 10)], base)
    const blocks = makeBlocks(items, area, base)
    const uids = blocks.flatMap((b) => b.members.map((m) => m.uid)).sort()
    expect(uids).toEqual(items.map((i) => i.uid).sort())
    const big = blocks[0]
    expect(big.cols * big.rows).toBe(big.members.length)
    expect(big.members.length).toBe(10)
    expect(big.item.w).toBe(big.cols * 1500 + (big.cols - 1) * 30)
    expect(big.item.h).toBe(big.rows * 750 + (big.rows - 1) * 30)
    expect(big.item.uid).toBe('blk:p3#0')
    // compact, not a 10x1 line
    expect(Math.min(big.cols, big.rows)).toBeGreaterThan(1)
  })

  it('keeps single items as they are', () => {
    const items = itemsOf([piece('p1', 600, 400, 1), piece('p2', 100, 100, 4)], base)
    const blocks = makeBlocks(items, area, base)
    const single = blocks.find((b) => b.members[0].pieceId === 'p1')!
    expect(single.item).toBe(single.members[0])
  })

  it('splits groups that do not fit the area into several blocks', () => {
    const items = itemsOf([piece('p1', 500, 500, 40)], base)
    const blocks = makeBlocks(items, { x: 0, y: 0, w: 10300, h: 10300 }, base)
    expect(blocks.reduce((a, b) => a + b.members.length, 0)).toBe(40)
    for (const b of blocks) expect(fitsIn(b.item, 10300, 10300)).toBe(true)
  })

  it('keeps the pieces rotation rule on the block', () => {
    const items = itemsOf([{ ...piece('p1', 200, 100, 6), canRotate: false }], base)
    const blocks = makeBlocks(items, area, base)
    expect(blocks.every((b) => !b.item.canRotate)).toBe(true)
  })
})

describe('expandBlock', () => {
  const items = itemsOf([piece('p1', 200, 100, 6)], { ...base, kerf: 0 })

  for (const rotated of [false, true]) {
    it(`expands a ${rotated ? 'rotated' : 'plain'} block into pieces with a valid subtree`, () => {
      const settings = { ...base, kerf: 20 }
      const [block] = makeBlocks(items, { x: 0, y: 0, w: 99999, h: 99999 }, settings)
      const bp = place(block.item, 100, 50, rotated)
      const ps = expandBlock(block, bp, settings.kerf)
      expect(ps).toHaveLength(6)
      for (const p of ps) {
        expect(p.rotated).toBe(rotated)
        expect(p.x).toBeGreaterThanOrEqual(bp.x)
        expect(p.y).toBeGreaterThanOrEqual(bp.y)
        expect(p.x + p.w).toBeLessThanOrEqual(bp.x + bp.w)
        expect(p.y + p.h).toBeLessThanOrEqual(bp.y + bp.h)
      }
      const tree = blockTree(bp, ps, settings.kerf)
      const ls = leaves(tree)
      expect(ls).toHaveLength(6)
      expect(ls.every((l) => l.kind === 'leaf' && l.placementUid)).toBe(true)
    })
  }
})

describe('withBlockGrouping', () => {
  it('produces valid layouts with the strip packer on the benchmark', () => {
    const settings = { ...benchmark.settings, blockGrouping: true }
    const layout = packSheets(
      'strip',
      benchmark.pieces,
      benchmark.stock,
      settings,
      withBlockGrouping(fillStrip),
    )
    expect(validateLayout(layout, benchmark.pieces, benchmark.stock, settings)).toEqual([])
    expect(layout.unplaced).toEqual([])
  })

  it('falls back to single pieces when a block does not fit', () => {
    // After the 600 wide piece only 400 is left: the 2x2 block cannot go there, three singles can.
    const settings = { ...base, kerf: 0, allowRotation: false }
    const pieces = [piece('p1', 600, 1000, 1), piece('p2', 300, 300, 4)]
    const r = withBlockGrouping(fillStrip)(
      { x: 0, y: 0, w: 10000, h: 10000 },
      itemsOf(pieces, settings),
      settings,
      sheet('s1', 1000, 1000, 1),
    )
    expect(r.placements).toHaveLength(4)
    const layout = packSheets(
      'strip',
      pieces,
      [sheet('s1', 1000, 1000, null)],
      settings,
      withBlockGrouping(fillStrip),
    )
    expect(validateLayout(layout, pieces, [sheet('s1', 1000, 1000, null)], settings)).toEqual([])
  })

  it('expands placements and returns a null tree when the inner fill has none', () => {
    // A tree-less fill: items left to right in one row.
    const row: FillSheet = (area, items, settings) => {
      const placements = []
      let x = area.x
      for (const it of items) {
        if (it.w <= area.x + area.w - x && it.h <= area.h) {
          placements.push(place(it, x, area.y, false))
          x += it.w + settings.kerf
        }
      }
      return { placements, cutTree: null }
    }
    const pieces = [piece('p1', 100, 100, 6), piece('p2', 300, 200, 2)]
    const stock = [sheet('s1', 2000, 1000, null)]
    const layout = packSheets('strip', pieces, stock, base, withBlockGrouping(row))
    expect(validateLayout(layout, pieces, stock, base, { requireTree: false })).toEqual([])
    expect(layout.sheets.every((s) => s.cutTree === null)).toBe(true)
    expect(layout.unplaced).toEqual([])
  })

  it('places block pieces next to each other', () => {
    const pieces = [piece('p1', 150, 75, 10)]
    const stock = [sheet('s1', 1220, 2440, 1)]
    const layout = packSheets('strip', pieces, stock, base, withBlockGrouping(fillStrip))
    expect(validateLayout(layout, pieces, stock, base)).toEqual([])
    const ps = layout.sheets[0].placements
    const minX = Math.min(...ps.map((p) => p.x))
    const minY = Math.min(...ps.map((p) => p.y))
    const maxX = Math.max(...ps.map((p) => p.x + p.w))
    const maxY = Math.max(...ps.map((p) => p.y + p.h))
    // bounding box equals the sum of the pieces plus kerf gaps: a solid block
    const area = ps.reduce((a, p) => a + p.w * p.h, 0)
    expect((maxX - minX) * (maxY - minY)).toBeLessThan(area * 1.3)
  })
})
