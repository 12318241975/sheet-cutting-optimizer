import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type CutNode, type Placement, type Settings, type Sheet } from '../types'
import { buildCutTree, largestFreeRect, leftovers, sheetStats, usableOffcuts } from './index'
import { pl } from './testing'

const settings: Settings = { ...DEFAULT_SETTINGS, kerf: 10, edgeTrim: 0, minOffcut: { w: 100, h: 50 } }

function sheetWith(placements: Placement[], withTree = true, s: Settings = settings): Sheet {
  const t = s.edgeTrim
  const area = { x: t, y: t, w: 1000 - 2 * t, h: 1000 - 2 * t }
  return {
    id: 'sheet-1',
    stockId: 's1',
    w: 1000,
    h: 1000,
    placements,
    cutTree: withTree ? buildCutTree(placements, area, s.kerf) : null,
  }
}

describe('leftovers from the cut tree', () => {
  it('lists empty leaf panels with edge contact', () => {
    expect(leftovers(sheetWith([pl(0, 0, 0, 1000, 600)]), settings)).toEqual([
      { x: 0, y: 610, w: 1000, h: 390, scrap: false, touchesEdge: true },
    ])
  })

  it('marks leftovers below the minimum as scrap, in either orientation', () => {
    expect(leftovers(sheetWith([pl(0, 0, 0, 1000, 950)]), settings)[0]).toMatchObject({ h: 40, scrap: true })
    // 60 wide × 1000 tall: too narrow as 100 × 50, but fits rotated (50 × 100).
    expect(leftovers(sheetWith([pl(0, 0, 0, 930, 1000)]), settings)[0]).toMatchObject({ w: 60, scrap: false })
    expect(leftovers(sheetWith([pl(0, 0, 0, 950, 1000)]), settings)[0]).toMatchObject({ w: 40, scrap: true })
  })

  it('omits zero-size leftovers', () => {
    expect(leftovers(sheetWith([pl(0, 0, 0, 995, 1000)]), settings)).toEqual([])
  })

  it('flags holes that do not touch the usable area border', () => {
    const ps = [
      pl(0, 0, 0, 300, 1000),
      pl(1, 700, 0, 300, 1000),
      pl(2, 310, 0, 380, 300),
      pl(3, 310, 700, 380, 300),
    ]
    expect(leftovers(sheetWith(ps), settings)).toEqual([
      { x: 310, y: 310, w: 380, h: 380, scrap: false, touchesEdge: false },
    ])
  })

  it('measures edge contact against the trimmed area', () => {
    const s = { ...settings, edgeTrim: 20 }
    const offs = leftovers(sheetWith([pl(0, 20, 20, 960, 500)], true, s), s)
    expect(offs).toEqual([{ x: 20, y: 530, w: 960, h: 450, scrap: false, touchesEdge: true }])
  })

  it('merges leftover leaves split by a pointless cut', () => {
    const tree: CutNode = {
      kind: 'split',
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      dir: 'h',
      at: 50,
      children: [
        { kind: 'leaf', x: 0, y: 0, w: 100, h: 50, placementUid: 'q0#0' },
        {
          kind: 'split',
          x: 0,
          y: 53,
          w: 100,
          h: 47,
          dir: 'v',
          at: 40,
          children: [
            { kind: 'leaf', x: 0, y: 53, w: 40, h: 47 },
            { kind: 'leaf', x: 43, y: 53, w: 57, h: 47 },
          ],
        },
      ],
    }
    const sheet: Sheet = {
      id: 's',
      stockId: 's1',
      w: 100,
      h: 100,
      placements: [pl(0, 0, 0, 100, 50)],
      cutTree: tree,
    }
    expect(leftovers(sheet, { ...settings, kerf: 3 })).toEqual([
      { x: 0, y: 53, w: 100, h: 47, scrap: true, touchesEdge: true },
    ])
  })

  it('keeps the larger offcut whole and finds the largest free rect', () => {
    const sheet = sheetWith([pl(0, 0, 0, 600, 400)])
    expect(largestFreeRect(sheet, settings)).toEqual({ x: 0, y: 410, w: 1000, h: 590 })
    expect(usableOffcuts(sheet, settings).map((o) => [o.w, o.h])).toEqual([
      [1000, 590],
      [390, 400],
    ])
  })
})

describe('leftovers without a cut tree', () => {
  it('returns maximal free rectangles, keeping a kerf from pieces', () => {
    const sheet = sheetWith([pl(0, 0, 0, 600, 400)], false)
    const offs = leftovers(sheet, settings)
    expect(offs).toHaveLength(2)
    expect(offs).toContainEqual({ x: 610, y: 0, w: 390, h: 1000, scrap: false, touchesEdge: true })
    expect(offs).toContainEqual({ x: 0, y: 410, w: 1000, h: 590, scrap: false, touchesEdge: true })
    expect(largestFreeRect(sheet, settings)).toEqual({ x: 0, y: 410, w: 1000, h: 590 })
  })

  it('finds a hole in the middle', () => {
    const ps = [
      pl(0, 0, 0, 300, 1000),
      pl(1, 700, 0, 300, 1000),
      pl(2, 300, 0, 400, 300),
      pl(3, 300, 700, 400, 300),
    ]
    // Pieces touch (not cuttable), but free space is still computed.
    const offs = leftovers(sheetWith(ps, false), settings)
    expect(offs).toEqual([{ x: 310, y: 310, w: 380, h: 380, scrap: false, touchesEdge: false }])
  })

  it('treats a full sheet as having no free space', () => {
    expect(largestFreeRect(sheetWith([pl(0, 0, 0, 1000, 1000)], false), settings)).toBeNull()
    expect(leftovers(sheetWith([pl(0, 0, 0, 1000, 1000)], false), settings)).toEqual([])
  })
})

describe('sheetStats', () => {
  it('reports area, utilization, cut count and leftovers', () => {
    const st = sheetStats(sheetWith([pl(0, 0, 0, 600, 400)]), settings)
    expect(st).toMatchObject({ placedArea: 240000, sheetArea: 1000000, utilization: 0.24, cutCount: 2 })
    expect(st.leftovers).toHaveLength(2)
  })

  it('rebuilds a missing tree to count cuts', () => {
    const st = sheetStats(sheetWith([pl(0, 0, 0, 600, 400)], false), settings)
    expect(st.cutCount).toBe(2)
    expect(st.guillotine).toBe(true)
  })
})
