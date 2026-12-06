import { describe, expect, it } from 'vitest'
import { validateLayout } from '../../tests/validator'
import { allJobs, benchmark, rng, type Job } from '../../tests/fixtures/jobs'
import { fitsIn, leaf, packSheets, place, splitRect, usableArea, type FillSheet } from '../solver/common'
import type { CutNode, Layout, Placement, Rect, Settings, SheetStock } from '../types'
import { buildCutList, buildCutTree, countCuts, isGuillotine } from './index'
import { pl, randomGuillotineLayout, singleSheetJob } from './testing'

/** Copy of the reference packer in tests/validator.test.ts: one piece per sheet. */
const onePerSheet: FillSheet = (area, items, settings) => {
  for (const item of items) {
    if (!fitsIn(item, area.w, area.h)) continue
    const rotated = !(item.w <= area.w && item.h <= area.h)
    const p = place(item, area.x, area.y, rotated)
    let tree: CutNode = leaf(p, p.uid)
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

/** Simple shelf packer without a tree: rows left to right, kerf between. */
const shelves: FillSheet = (area, items, settings) => {
  const k = settings.kerf
  const placements: Placement[] = []
  let y = area.y
  let x = area.x
  let rowH = 0
  for (const item of items) {
    let w = item.w
    let h = item.h
    if (item.canRotate && item.h > item.w) [w, h] = [h, w]
    if (x > area.x && x + w > area.x + area.w) {
      y += rowH + k
      x = area.x
      rowH = 0
    }
    if (x + w > area.x + area.w || y + h > area.y + area.h) continue
    placements.push(place(item, x, y, w !== item.w))
    x += w + k
    rowH = Math.max(rowH, h)
  }
  return { placements, cutTree: null }
}

function rebuildAndValidate(layout: Layout, job: Job) {
  for (const sheet of layout.sheets) {
    const stock = job.stock.find((s) => s.id === sheet.stockId)!
    const tree = buildCutTree(sheet.placements, usableArea(stock, job.settings), job.settings.kerf)
    expect(tree, `${job.name} ${sheet.id}`).not.toBeNull()
    sheet.cutTree = tree
  }
  expect(
    validateLayout(layout, job.pieces, job.stock, job.settings, { checkUnplaced: false }),
    job.name,
  ).toEqual([])
}

describe('buildCutTree', () => {
  it('rebuilds trees for the reference packer on every job', () => {
    for (const job of allJobs) {
      const layout = packSheets('strip', job.pieces, job.stock, job.settings, onePerSheet)
      rebuildAndValidate(layout, job)
    }
  })

  it('builds trees for shelf (strip) layouts on every job', () => {
    for (const job of allJobs) {
      const layout = packSheets('strip', job.pieces, job.stock, job.settings, shelves)
      rebuildAndValidate(layout, job)
    }
  })

  it('makes strip cuts level 1 and in-strip cuts level 2 for a hand-made strip layout', () => {
    const k = 3
    // Two full-width strips (rows), sheet 200 × 100.
    const ps = [
      pl(0, 0, 0, 60, 40),
      pl(1, 63, 0, 60, 30),
      pl(2, 126, 0, 74, 40),
      pl(3, 0, 43, 100, 57),
      pl(4, 103, 43, 97, 50),
    ]
    const area = { x: 0, y: 0, w: 200, h: 100 }
    const tree = buildCutTree(ps, area, k)!
    const job = singleSheetJob(200, 100, ps, tree, { kerf: k })
    expect(validateLayout(job.layout, job.pieces, job.stock, job.settings)).toEqual([])
    const cuts = buildCutList(tree)
    expect(cuts.filter((c) => c.level === 1).map((c) => [c.dir, c.x1, c.y1])).toEqual([['h', 0, 40]])
    expect(cuts.filter((c) => c.level === 2).map((c) => [c.dir, c.x1])).toEqual([
      ['v', 60],
      ['v', 123],
      ['v', 100],
    ])
    // Short pieces trimmed at level 3: q1 (h 30 < 40) and q4 (h 50 < 57).
    expect(cuts.filter((c) => c.level === 3).map((c) => [c.dir, c.y1])).toEqual([
      ['h', 30],
      ['h', 93],
    ])
    expect(countCuts(tree)).toBe(6)
  })

  it('builds trees for random guillotine layouts with kerf gaps', () => {
    const r = rng(42)
    for (let n = 0; n < 200; n++) {
      const kerf = [0, 1, 3, 30][n % 4]
      const trim = n % 3 === 0 ? 50 : 0
      const W = 2000 + Math.floor(r() * 2000)
      const H = 2000 + Math.floor(r() * 2000)
      const area = { x: trim, y: trim, w: W - 2 * trim, h: H - 2 * trim }
      const ps = randomGuillotineLayout(r, area, kerf)
      const tree = buildCutTree(ps, area, kerf)
      expect(tree, `layout ${n}`).not.toBeNull()
      const job = singleSheetJob(W, H, ps, tree, { kerf, edgeTrim: trim })
      expect(validateLayout(job.layout, job.pieces, job.stock, job.settings), `layout ${n}`).toEqual([])
    }
  })

  it('builds trees for random grids', () => {
    const r = rng(7)
    for (let n = 0; n < 50; n++) {
      const kerf = 30
      const ps: Placement[] = []
      let y = 0
      for (let row = 0; row < 5; row++) {
        const rowH = 100 + Math.floor(r() * 200)
        let x = 0
        for (let col = 0; col < 6; col++) {
          const w = 50 + Math.floor(r() * 200)
          if (r() < 0.8) ps.push(pl(ps.length, x, y, w, rowH - Math.floor(r() * 3) * 20))
          x += w + kerf + Math.floor(r() * 3) * 10
        }
        y += rowH + kerf + Math.floor(r() * 3) * 10
      }
      const area = { x: 0, y: 0, w: 3000, h: 2000 }
      const tree = buildCutTree(ps, area, kerf)
      expect(tree).not.toBeNull()
      const job = singleSheetJob(3000, 2000, ps, tree, { kerf })
      expect(validateLayout(job.layout, job.pieces, job.stock, job.settings)).toEqual([])
    }
  })

  it('returns a single leftover leaf for an empty sheet and a leaf for a full one', () => {
    const area = { x: 0, y: 0, w: 100, h: 100 }
    expect(buildCutTree([], area, 3)).toEqual({ kind: 'leaf', ...area })
    expect(buildCutTree([pl(0, 0, 0, 100, 100)], area, 3)).toEqual({
      kind: 'leaf',
      ...area,
      placementUid: 'q0#0',
    })
  })

  it('returns null for a pinwheel', () => {
    const area = { x: 0, y: 0, w: 100, h: 100 }
    const four = [pl(0, 0, 0, 60, 40), pl(1, 63, 0, 37, 60), pl(2, 40, 63, 60, 37), pl(3, 0, 43, 37, 57)]
    expect(buildCutTree(four, area, 3)).toBeNull()
    const five = [
      pl(0, 0, 0, 60, 40),
      pl(1, 60, 0, 40, 60),
      pl(2, 40, 60, 60, 40),
      pl(3, 0, 40, 40, 60),
      pl(4, 40, 40, 20, 20),
    ]
    expect(buildCutTree(five, area, 0)).toBeNull()
  })

  it('returns null when the gap between two pieces is narrower than the kerf', () => {
    const area = { x: 0, y: 0, w: 100, h: 50 }
    expect(buildCutTree([pl(0, 0, 0, 40, 50), pl(1, 42, 0, 40, 50)], area, 3)).toBeNull()
    expect(buildCutTree([pl(0, 0, 0, 40, 50), pl(1, 43, 0, 40, 50)], area, 3)).not.toBeNull()
  })

  it('returns null for overlapping pieces, pieces outside the area, and unreachable slivers', () => {
    const area = { x: 10, y: 10, w: 100, h: 100 }
    expect(buildCutTree([pl(0, 10, 10, 40, 40), pl(1, 30, 30, 40, 40)], area, 0)).toBeNull()
    expect(buildCutTree([pl(0, 5, 10, 40, 40)], area, 0)).toBeNull()
    // 2 units of material in front of the piece, kerf 3: no cut can take it off.
    expect(buildCutTree([pl(0, 12, 10, 40, 40)], area, 3)).toBeNull()
    // A sliver of less than a kerf after the piece is fine (the kerf eats it).
    const t = buildCutTree([pl(0, 10, 10, 98, 40)], area, 3)
    expect(t).not.toBeNull()
  })

  it('respects edge trim: root is the usable area', () => {
    const trim = 100
    const stock: SheetStock = { id: 's1', w: 2000, h: 1000, quantity: null }
    const settings: Settings = { ...benchmark.settings, edgeTrim: trim }
    const area = usableArea(stock, settings)
    const ps = [pl(0, trim, trim, 500, 300), pl(1, trim + 530, trim, 500, 300)]
    const tree = buildCutTree(ps, area, settings.kerf)!
    expect(tree).toMatchObject(area)
    const job = singleSheetJob(2000, 1000, ps, tree, { kerf: settings.kerf, edgeTrim: trim })
    expect(validateLayout(job.layout, job.pieces, job.stock, job.settings)).toEqual([])
    // A piece in the trim border is not cuttable.
    expect(buildCutTree([pl(0, 0, 0, 500, 300)], area, settings.kerf)).toBeNull()
  })

  it('handles a cut whose kerf runs past the panel end (zero-size child)', () => {
    const area = { x: 0, y: 0, w: 100, h: 100 }
    const tree = buildCutTree([pl(0, 0, 0, 99, 100)], area, 3)!
    expect(tree).toMatchObject({ kind: 'split', dir: 'v', at: 99 })
    if (tree.kind === 'split') expect(tree.children[1]).toMatchObject({ x: 100, w: 0 })
  })

  it('is fast: 200 placements in under 20 ms', () => {
    const k = 30
    const ps: Placement[] = []
    for (let i = 0; i < 20; i++)
      for (let j = 0; j < 10; j++) ps.push(pl(ps.length, i * (100 + k), j * (200 + k), 100, 200))
    const area: Rect = { x: 0, y: 0, w: 20 * 130, h: 10 * 230 }
    let best = Infinity
    for (let n = 0; n < 5; n++) {
      const t0 = performance.now()
      const tree = buildCutTree(ps, area, k)
      best = Math.min(best, performance.now() - t0)
      expect(tree).not.toBeNull()
    }
    expect(best).toBeLessThan(20)
  })
})

describe('isGuillotine', () => {
  it('checks a sheet against its settings', () => {
    const settings = { ...benchmark.settings, kerf: 3, edgeTrim: 0 }
    const sheet = { id: 'sheet-1', stockId: 's1', w: 100, h: 100, cutTree: null }
    expect(
      isGuillotine({ ...sheet, placements: [pl(0, 0, 0, 40, 100), pl(1, 43, 0, 40, 100)] }, settings),
    ).toBe(true)
    expect(
      isGuillotine({ ...sheet, placements: [pl(0, 0, 0, 40, 100), pl(1, 42, 0, 40, 100)] }, settings),
    ).toBe(false)
  })
})
