import { describe, expect, it } from 'vitest'
import {
  fitsIn,
  leaf,
  packSheets,
  place,
  sortItems,
  splitRect,
  expandItems,
  type FillSheet,
} from '../src/solver/common'
import type { CutNode, Layout } from '../src/types'
import { allJobs, benchmark } from './fixtures/jobs'
import { validateLayout } from './validator'

/** Reference packer: one piece per sheet, in the corner, with a valid cut tree. */
const onePerSheet: FillSheet = (area, items, settings) => {
  for (const item of items) {
    if (!fitsIn(item, area.w, area.h)) continue
    const rotated = !(item.w <= area.w && item.h <= area.h)
    const p = place(item, area.x, area.y, rotated)
    let tree: CutNode = leaf(p, p.uid)
    // Cut the piece out: vertical cut then horizontal, only where material remains.
    if (p.h < area.h) {
      const [top, bottom] = splitRect({ ...area, w: p.w }, 'h', area.y + p.h, settings.kerf)
      tree = {
        kind: 'split',
        ...area,
        w: p.w,
        dir: 'h',
        at: area.y + p.h,
        children: [leaf(top, p.uid), leaf(bottom)],
      }
    }
    if (p.w < area.w) {
      const [left, right] = splitRect(area, 'v', area.x + p.w, settings.kerf)
      tree = {
        kind: 'split',
        ...area,
        dir: 'v',
        at: area.x + p.w,
        children: [{ ...tree, ...left } as CutNode, leaf(right)],
      }
    }
    return { placements: [p], cutTree: tree }
  }
  return { placements: [], cutTree: null }
}

describe('shared validator', () => {
  it('accepts the reference packer on every job', () => {
    for (const job of allJobs) {
      const layout = packSheets('strip', job.pieces, job.stock, job.settings, onePerSheet)
      expect(validateLayout(layout, job.pieces, job.stock, job.settings), job.name).toEqual([])
    }
  })

  const good = (): Layout =>
    packSheets('strip', benchmark.pieces, benchmark.stock, benchmark.settings, onePerSheet)

  it('catches overlaps and kerf violations', () => {
    const l = good()
    const a = l.sheets[0]
    a.placements.push({ ...a.placements[0], uid: 'p1#5', x: a.placements[0].x + a.placements[0].w + 1 })
    l.sheets[1].placements = []
    l.sheets[1].cutTree = null
    const errors = validateLayout(l, benchmark.pieces, benchmark.stock, benchmark.settings)
    expect(errors.some((e) => e.includes('closer than kerf'))).toBe(true)
  })

  it('catches pieces outside the sheet or the trim', () => {
    const l = good()
    l.sheets[0].placements[0].x = -1
    l.sheets[0].cutTree = null
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, benchmark.settings).join()).toMatch(/outside/)
    const trimmed = { ...benchmark.settings, edgeTrim: 50 }
    const l2 = good()
    l2.sheets.forEach((s) => (s.cutTree = null))
    expect(validateLayout(l2, benchmark.pieces, benchmark.stock, trimmed).join()).toMatch(/edge trim/)
  })

  it('catches missing and duplicated pieces', () => {
    const l = good()
    l.unplaced.pop()
    l.unplaced.push({ uid: 'p1#0', pieceId: 'p1' })
    const errors = validateLayout(l, benchmark.pieces, benchmark.stock, benchmark.settings)
    expect(errors.some((e) => e.includes('appears 2 times'))).toBe(true)
    expect(errors.some((e) => e.includes('appears 0 times'))).toBe(true)
  })

  it('catches inventory overuse and broken cut trees', () => {
    const l = good()
    const errors = validateLayout(
      l,
      benchmark.pieces,
      [{ ...benchmark.stock[0], quantity: 1 }],
      benchmark.settings,
    )
    expect(errors.some((e) => e.includes('used 5 > 1'))).toBe(true)
    const t = l.sheets[0].cutTree
    if (t?.kind === 'split') t.at += 1
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, benchmark.settings).join()).toMatch(
      /cut tree|split/,
    )
  })
})

describe('common helpers', () => {
  it('sorts by area with instances kept together', () => {
    const items = sortItems(expandItems(benchmark.pieces, benchmark.settings), 'area')
    expect(items[0].pieceId).toBe('p1')
    expect(items.at(-1)!.pieceId).toBe('p3')
    expect(items.slice(0, 6).every((i) => i.pieceId === 'p1')).toBe(true)
  })

  it('respects inventory and sends leftovers to Unplaced', () => {
    const stock = [{ ...benchmark.stock[0], quantity: 2 }]
    const l = packSheets('strip', benchmark.pieces, stock, benchmark.settings, onePerSheet)
    expect(l.sheets).toHaveLength(2)
    expect(l.unplaced).toHaveLength(52 - 2)
  })

  it('splitRect removes the kerf band', () => {
    expect(splitRect({ x: 0, y: 0, w: 100, h: 50 }, 'v', 40, 3)).toEqual([
      { x: 0, y: 0, w: 40, h: 50 },
      { x: 43, y: 0, w: 57, h: 50 },
    ])
    expect(splitRect({ x: 0, y: 0, w: 100, h: 50 }, 'h', 49, 3)[1]).toEqual({ x: 0, y: 50, w: 100, h: 0 })
  })
})
