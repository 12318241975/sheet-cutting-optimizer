import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  DEFAULT_WEIGHTS,
  type Layout,
  type Piece,
  type Placement,
  type Settings,
} from '../types'
import {
  disjointFreeRects,
  scoreDetails,
  scoreLayout,
  TIE_BREAK_BAND,
  tieBreakScale,
  UNPLACED_PENALTY,
} from './scoring'
import { rng } from '../../tests/fixtures/jobs'

const settings: Settings = { ...DEFAULT_SETTINGS, kerf: 0, edgeTrim: 0, minOffcut: { w: 50, h: 50 } }

function pl(uid: string, x: number, y: number, w: number, h: number): Placement {
  return { uid, pieceId: uid.split('#')[0], x, y, w, h, rotated: false }
}

function layoutOf(sheets: Placement[][], unplaced: Layout['unplaced'] = [], size = 1000): Layout {
  return {
    sheets: sheets.map((placements, i) => ({
      id: `sheet-${i + 1}`,
      stockId: 's1',
      w: size,
      h: size,
      placements,
      cutTree: null,
    })),
    unplaced,
    algorithm: 'strip',
    sort: 'area',
    rotation: true,
    blockGrouping: false,
  }
}

describe('scoreLayout: each term on hand-made layouts', () => {
  it('two identical strips side by side: every term at its best', () => {
    const pieces: Piece[] = [{ id: 'a', w: 400, h: 1000, quantity: 2 }]
    const layout = layoutOf([[pl('a#0', 0, 0, 400, 1000), pl('a#1', 400, 0, 400, 1000)]])
    const s = scoreLayout(layout, pieces, settings)
    expect(s.utilization).toBeCloseTo(0.8)
    expect(s.sheetsUsed).toBe(1)
    expect(s.cutCount).toBe(2)
    expect(s.grouping).toBe(1)
    expect(s.offcutQuality).toBe(1)
    expect(s.offcutPosition).toBe(0)
    expect(s.stopCuts).toBe(0)
    expect(s.plungeCuts).toBe(0)
    // 0.8 + k·(sheets 0.1·1 + cuts 0.05·1 (1 cut per piece) + 0.05 + 0.05 − 0),
    // k = 0.01 ÷ (sum of the tie-breaker weights 0.38)
    expect(s.total).toBeCloseTo(0.8 + (0.01 / 0.38) * 0.25, 9)
  })

  it('a hole in the middle is an interior offcut (position penalty 1)', () => {
    const pieces: Piece[] = [
      { id: 'a', w: 1000, h: 300, quantity: 2 },
      { id: 'b', w: 300, h: 400, quantity: 2 },
    ]
    const layout = layoutOf([
      [
        pl('a#0', 0, 0, 1000, 300),
        pl('a#1', 0, 700, 1000, 300),
        pl('b#0', 0, 300, 300, 400),
        pl('b#1', 700, 300, 300, 400),
      ],
    ])
    const s = scoreLayout(layout, pieces, settings)
    expect(s.offcutPosition).toBe(1)
    expect(s.offcutQuality).toBe(1)
    expect(s.grouping).toBe(0)
    expect(s.utilization).toBeCloseTo(0.84)
  })

  it('offcut quality = largest leftover ÷ total leftover (disjoint)', () => {
    const pieces: Piece[] = [{ id: 'a', w: 500, h: 500, quantity: 1 }]
    const s = scoreLayout(layoutOf([[pl('a#0', 0, 0, 500, 500)]]), pieces, settings)
    expect(s.offcutQuality).toBeCloseTo(2 / 3)
    expect(s.offcutPosition).toBe(0)
  })

  it('grouping: same piece or same size, within kerf + tolerance, sharing an edge', () => {
    const k: Settings = { ...settings, kerf: 30 }
    const pieces: Piece[] = [
      { id: 'p1', w: 300, h: 300, quantity: 1 },
      { id: 'p2', w: 300, h: 300, quantity: 1 },
      { id: 'p3', w: 200, h: 100, quantity: 1 },
      { id: 'p4', w: 100, h: 100, quantity: 2 },
    ]
    const layout = layoutOf([
      [
        pl('p1#0', 0, 0, 300, 300),
        pl('p2#0', 330, 0, 300, 300), // same size, one kerf apart → grouped
        pl('p3#0', 0, 500, 200, 100), // unique: not counted at all
        pl('p4#0', 0, 800, 100, 100),
        pl('p4#1', 300, 800, 100, 100), // too far apart
      ],
    ])
    expect(scoreLayout(layout, pieces, k).grouping).toBeCloseTo(2 / 4)
  })

  it('grouping ignores pieces that only touch at a corner', () => {
    const pieces: Piece[] = [{ id: 'a', w: 100, h: 100, quantity: 2 }]
    const layout = layoutOf([[pl('a#0', 0, 0, 100, 100), pl('a#1', 100, 100, 100, 100)]])
    expect(scoreLayout(layout, pieces, settings).grouping).toBe(0)
  })

  it('cut term rewards fewer cuts per piece', () => {
    const pieces: Piece[] = [{ id: 'a', w: 500, h: 500, quantity: 1 }]
    const d = scoreDetails(layoutOf([[pl('a#0', 0, 0, 500, 500)]]), pieces, settings)
    // 2 cuts for 1 piece → score clamp(2 − 2, 0, 1) = 0
    expect(d.breakdown.cutCount).toBe(2)
    expect(d.contributions.cutCount).toBe(0)
  })

  it('sheets term = lower bound ÷ sheets used', () => {
    const pieces: Piece[] = [{ id: 'a', w: 500, h: 500, quantity: 2 }]
    const two = scoreDetails(
      layoutOf([[pl('a#0', 0, 0, 500, 500)], [pl('a#1', 0, 0, 500, 500)]]),
      pieces,
      settings,
    )
    expect(two.breakdown.sheetsUsed).toBe(2)
    expect(two.minSheets).toBe(1)
    expect(two.contributions.sheetsUsed).toBeCloseTo(
      (tieBreakScale(DEFAULT_WEIGHTS) * DEFAULT_WEIGHTS.sheetsUsed) / 2,
    )
  })

  it('total uses settings.weights', () => {
    const pieces: Piece[] = [{ id: 'a', w: 400, h: 1000, quantity: 2 }]
    const layout = layoutOf([[pl('a#0', 0, 0, 400, 1000), pl('a#1', 400, 0, 400, 1000)]])
    const weights = {
      ...DEFAULT_WEIGHTS,
      utilization: 0,
      sheetsUsed: 0,
      cutCount: 0,
      offcutQuality: 0,
      grouping: 2,
    }
    expect(scoreLayout(layout, pieces, { ...settings, weights }).total).toBeCloseTo(2)
  })

  it('contributions sum to the total', () => {
    const pieces: Piece[] = [{ id: 'a', w: 500, h: 500, quantity: 3 }]
    const d = scoreDetails(
      layoutOf([[pl('a#0', 0, 0, 500, 500), pl('a#1', 500, 0, 500, 500)]], [{ uid: 'a#2', pieceId: 'a' }]),
      pieces,
      settings,
    )
    const sum = Object.values(d.contributions).reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(d.breakdown.total)
  })
})

describe('scoreLayout: ranking rules', () => {
  it('a layout with unplaced pieces never outranks one that places all', () => {
    const pieces: Piece[] = [
      { id: 'a', w: 1000, h: 1000, quantity: 1 },
      { id: 'b', w: 100, h: 100, quantity: 1 },
    ]
    // Places only the big piece: 100% utilization, perfect everything.
    const partial = layoutOf([[pl('a#0', 0, 0, 1000, 1000)]], [{ uid: 'b#0', pieceId: 'b' }])
    // Places both on two sheets: ~50% utilization.
    const full = layoutOf([[pl('a#0', 0, 0, 1000, 1000)], [pl('b#0', 0, 0, 100, 100)]])
    const sp = scoreLayout(partial, pieces, settings)
    const sf = scoreLayout(full, pieces, settings)
    expect(sp.utilization).toBeGreaterThan(sf.utilization)
    expect(sf.total).toBeGreaterThan(sp.total)
    expect(sf.total - sp.total).toBeGreaterThan(UNPLACED_PENALTY - 2)
  })

  it('utilization dominates: a much fuller layout beats one with perfect tie-breakers', () => {
    const pieces: Piece[] = [{ id: 'a', w: 450, h: 450, quantity: 4 }]
    // One sheet, pieces in the corners: 81% but cross-shaped leftover, no grouping.
    const tight = layoutOf([
      [
        pl('a#0', 0, 0, 450, 450),
        pl('a#1', 550, 0, 450, 450),
        pl('a#2', 0, 550, 450, 450),
        pl('a#3', 550, 550, 450, 450),
      ],
    ])
    // Two sheets, two pieces each side by side: 40.5%.
    const loose = layoutOf([
      [pl('a#0', 0, 0, 450, 450), pl('a#1', 450, 0, 450, 450)],
      [pl('a#2', 0, 0, 450, 450), pl('a#3', 450, 0, 450, 450)],
    ])
    const st = scoreLayout(tight, pieces, settings)
    const sl = scoreLayout(loose, pieces, settings)
    expect(st.grouping).toBeLessThan(sl.grouping)
    expect(st.total).toBeGreaterThan(sl.total)
  })

  it('tie-breakers decide between layouts with equal utilization', () => {
    const pieces: Piece[] = [{ id: 'a', w: 400, h: 400, quantity: 2 }]
    const together = layoutOf([[pl('a#0', 0, 0, 400, 400), pl('a#1', 400, 0, 400, 400)]])
    const apart = layoutOf([[pl('a#0', 0, 0, 400, 400), pl('a#1', 600, 600, 400, 400)]])
    const a = scoreLayout(together, pieces, settings)
    const b = scoreLayout(apart, pieces, settings)
    expect(a.utilization).toBeCloseTo(b.utilization)
    expect(a.total).toBeGreaterThan(b.total)
  })
})

describe('scoreLayout: utilization dominates (property)', () => {
  /** A random layout: 1–4 sheets of mixed stock sizes, random pieces (overlap allowed). */
  function randomLayout(r: () => number): Layout {
    const sizes = [
      [12200, 24400],
      [10000, 20000],
      [6000, 12000],
    ]
    const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
    const n = int(1, 4)
    const sheets: Layout['sheets'] = []
    for (let i = 0; i < n; i++) {
      const [w, h] = sizes[int(0, 2)]
      const placements: Placement[] = []
      const count = int(1, 12)
      for (let k = 0; k < count; k++) {
        const pw = int(5, 60) * 100
        const ph = int(5, 60) * 100
        const id = `p${int(1, 4)}`
        placements.push({
          uid: `${id}#${i}-${k}`,
          pieceId: id,
          x: int(0, Math.max(0, w - pw)),
          y: int(0, Math.max(0, h - ph)),
          w: Math.min(pw, w),
          h: Math.min(ph, h),
          rotated: false,
        })
      }
      sheets.push({ id: `sheet-${i + 1}`, stockId: `s${w}`, w, h, placements, cutTree: null })
    }
    return { sheets, unplaced: [], algorithm: 'strip', sort: 'area', rotation: true, blockGrouping: false }
  }
  const pieces: Piece[] = [1, 2, 3, 4].map((i) => ({ id: `p${i}`, w: 2000, h: 2000, quantity: 10 }))

  it('a layout more than 1 point fuller always scores higher, whatever the tie-breakers', () => {
    const r = rng(42)
    let checked = 0
    for (let i = 0; i < 400; i++) {
      // Random non-negative weights too: the property must hold for any of them.
      const weights = {
        utilization: 0.2 + r() * 2,
        sheetsUsed: r(),
        cutCount: r(),
        grouping: r(),
        offcutQuality: r(),
        offcutPosition: r(),
        stopCut: r(),
        plungeCut: r(),
      }
      const s: Settings = { ...settings, weights }
      const a = scoreLayout(randomLayout(r), pieces, s)
      const b = scoreLayout(randomLayout(r), pieces, s)
      const [hi, lo] = a.utilization >= b.utilization ? [a, b] : [b, a]
      if (hi.utilization - lo.utilization > TIE_BREAK_BAND) {
        checked++
        expect(hi.total).toBeGreaterThan(lo.total)
      }
    }
    expect(checked).toBeGreaterThan(100)
  })

  it('9 sheets at 62.5% never beat 10 sheets at 65.7% (reviewer case)', () => {
    // Mixed stock: fewer sheets, better cuts and grouping, but more board used.
    const big = { w: 12200, h: 24400 }
    const mk = (n: number, fill: number, grouped: boolean): Layout => ({
      sheets: Array.from({ length: n }, (_, i) => {
        const h = Math.round(big.h * fill)
        const placements: Placement[] = grouped
          ? [pl(`a#${i}a`, 0, 0, big.w / 2, h), pl(`a#${i}b`, big.w / 2, 0, big.w / 2, h)]
          : [pl(`a#${i}a`, 0, 0, big.w / 2, h), pl(`b#${i}b`, big.w / 2 + 3000, 0, big.w / 2 - 3000, h)]
        return { id: `sheet-${i + 1}`, stockId: 's1', ...big, placements, cutTree: null }
      }),
      unplaced: [],
      algorithm: 'strip',
      sort: 'area',
      rotation: true,
      blockGrouping: false,
    })
    const pieces: Piece[] = [
      { id: 'a', w: 6100, h: 15000, quantity: 20 },
      { id: 'b', w: 3100, h: 15000, quantity: 10 },
    ]
    const fewer = scoreLayout(mk(9, 0.625, true), pieces, settings)
    const fuller = scoreLayout(mk(10, 0.875, false), pieces, settings) // U ≈ 66%
    expect(fuller.utilization - fewer.utilization).toBeGreaterThan(0.01)
    expect(fewer.sheetsUsed).toBeLessThan(fuller.sheetsUsed)
    expect(fewer.grouping).toBeGreaterThan(fuller.grouping)
    expect(fuller.total).toBeGreaterThan(fewer.total)
  })

  it('tie-breakers move the total by less than 1 point of utilization', () => {
    expect(tieBreakScale(DEFAULT_WEIGHTS) * 0.38).toBeCloseTo(
      TIE_BREAK_BAND * DEFAULT_WEIGHTS.utilization,
      12,
    )
    // Relative weights are kept: each term's points are k · weight · value.
    const pieces: Piece[] = [{ id: 'a', w: 400, h: 1000, quantity: 2 }]
    const layout = layoutOf([[pl('a#0', 0, 0, 400, 1000), pl('a#1', 400, 0, 400, 1000)]])
    const d = scoreDetails(layout, pieces, settings)
    expect(d.contributions.grouping / d.contributions.sheetsUsed).toBeCloseTo(
      DEFAULT_WEIGHTS.grouping / DEFAULT_WEIGHTS.sheetsUsed,
    )
  })
})

describe('disjointFreeRects', () => {
  it('partitions the free area without overlaps', () => {
    const area = { x: 0, y: 0, w: 1000, h: 1000 }
    const obstacles = [
      { x: 100, y: 100, w: 300, h: 300 },
      { x: 500, y: 200, w: 200, h: 600 },
    ]
    const rects = disjointFreeRects(area, obstacles)
    const total = rects.reduce((a, r) => a + r.w * r.h, 0)
    expect(total).toBe(1000 * 1000 - 300 * 300 - 200 * 600)
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]
        const b = rects[j]
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(overlap).toBe(false)
      }
  })
})
