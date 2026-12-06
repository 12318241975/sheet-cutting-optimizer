import { describe, expect, it } from 'vitest'
import { allJobs, rng } from '../../tests/fixtures/jobs'
import { validateLayout } from '../../tests/validator'
import { maxRectsPacker } from '../solver/maxrects'
import { countPartialCuts, scoreDetails, tieBreakScale } from '../solver/scoring'
import { skylinePacker } from '../solver/skyline'
import type { CutSegment, Len, Placement, Rect, Settings } from '../types'
import { buildCutTree, usableRect } from './checker'
import { buildCutList } from './cutList'
import { sheetStats } from './leftovers'
import { deriveSegments, fitsPartialLevel, segmentLength, sheetSegments } from './segments'
import { pl, randomGuillotineLayout, singleSheetJob } from './testing'

/**
 * Pinwheel: four pieces around a hole on a 1000 × 1000 mm sheet, kerf 3 mm.
 * Not guillotine-cuttable; one stop cut (along the top of C, from the right
 * edge to D) frees the rest for full cuts.
 */
const KERF = 30
const pinwheel: Placement[] = [
  pl(0, 0, 0, 6000, 4000), // A, top left
  pl(1, 6300, 0, 3700, 6000), // B, top right
  pl(2, 4000, 6300, 6000, 3700), // C, bottom right
  pl(3, 0, 4300, 3700, 5700), // D, bottom left
]
const pinwheelJob = (s: Partial<Settings> = {}) =>
  singleSheetJob(10000, 10000, pinwheel, null, { kerf: KERF, edgeTrim: 0, partialCuts: 'stop', ...s })

const lo = (s: CutSegment) => (s.dir === 'v' ? Math.min(s.y1, s.y2) : Math.min(s.x1, s.x2))
const hi = (s: CutSegment) => (s.dir === 'v' ? Math.max(s.y1, s.y2) : Math.max(s.x1, s.x2))
const at = (s: CutSegment) => (s.dir === 'v' ? s.x1 : s.y1)

/** Is the point an end of `s` on the usable border or on an earlier perpendicular cut (within a kerf)? */
function supported(s: CutSegment, x: Len, y: Len, earlier: CutSegment[], area: Rect, kerf: Len): boolean {
  const along = s.dir === 'v' ? y : x
  const across = s.dir === 'v' ? x : y
  const aLo = s.dir === 'v' ? area.y : area.x
  const aHi = aLo + (s.dir === 'v' ? area.h : area.w)
  if (along <= aLo || along >= aHi) return true
  return earlier.some(
    (o) =>
      o.dir !== s.dir && Math.abs(along - at(o)) <= kerf && across >= lo(o) - kerf && across <= hi(o) + kerf,
  )
}

/**
 * Independent checks of derived segments: kerf bands cross no piece, every
 * piece edge off the border lies on a cut, numbering is 1..n, and each type
 * matches which ends are supported at the time of cutting (a stop cut starts
 * at its supported end).
 */
function checkSegments(segs: CutSegment[], ps: Placement[], area: Rect, kerf: Len) {
  expect(segs.map((s) => s.order)).toEqual(segs.map((_, i) => i + 1))
  for (const s of segs) {
    expect(s.dir === 'v' ? s.x1 === s.x2 : s.y1 === s.y2).toBe(true)
    expect(hi(s)).toBeGreaterThan(lo(s))
    for (const p of ps) {
      const [ps0, ps1, pa0, pa1] =
        s.dir === 'v' ? [p.x, p.x + p.w, p.y, p.y + p.h] : [p.y, p.y + p.h, p.x, p.x + p.w]
      const crossesBand = kerf > 0 ? ps0 < at(s) + kerf && at(s) < ps1 : ps0 < at(s) && at(s) < ps1
      const overlapsAlong = pa0 < hi(s) && lo(s) < pa1
      expect(crossesBand && overlapsAlong, `cut ${s.order} crosses ${p.uid}`).toBe(false)
    }
  }
  for (const p of ps) {
    const edges: [CutSegment['dir'], Len, Len, Len, boolean][] = [
      ['v', p.x - kerf, p.y, p.y + p.h, p.x - kerf > area.x],
      ['v', p.x + p.w, p.y, p.y + p.h, p.x + p.w < area.x + area.w],
      ['h', p.y - kerf, p.x, p.x + p.w, p.y - kerf > area.y],
      ['h', p.y + p.h, p.x, p.x + p.w, p.y + p.h < area.y + area.h],
    ]
    for (const [dir, a, from, to, needed] of edges) {
      if (!needed) continue
      const cut = segs.some((s) => s.dir === dir && at(s) === a && lo(s) <= from && hi(s) >= to)
      expect(cut, `${p.uid} ${dir} edge at ${a}`).toBe(true)
    }
  }
  segs.forEach((s, i) => {
    const earlier = segs.slice(0, i)
    const start = supported(s, s.x1, s.y1, earlier, area, kerf)
    const end = supported(s, s.x2, s.y2, earlier, area, kerf)
    const expected = start && end ? 'full' : start ? 'stop' : end ? 'stop-reversed' : 'plunge'
    expect(expected, `cut ${s.order}`).toBe(s.type)
  })
}

describe('deriveSegments', () => {
  it('pinwheel: one stop cut, then full cuts', () => {
    const job = pinwheelJob()
    expect(validateLayout(job.layout, job.pieces, job.stock, job.settings)).toEqual([])
    const area = usableRect(job.layout.sheets[0], job.settings)
    expect(buildCutTree(pinwheel, area, KERF)).toBeNull()
    const segs = deriveSegments(pinwheel, area, KERF, job.settings.minStopCut)
    checkSegments(segs, pinwheel, area, KERF)
    expect(segs).toHaveLength(8)
    expect(segs.filter((s) => s.type === 'stop')).toHaveLength(1)
    expect(segs.filter((s) => s.type === 'plunge')).toHaveLength(0)
    // The stop cut comes first: along C's top, from the right edge, stopping at D.
    expect(segs[0]).toMatchObject({ type: 'stop', dir: 'h', x1: 10000, y1: 6270, x2: 3700, y2: 6270 })
    expect(segmentLength(segs[0])).toBe(6300)
  })

  it('kerf 0: shared piece edges merge into one cut', () => {
    // Two pieces stacked with no kerf: their right edges form one line.
    const ps = [pl(0, 0, 0, 400, 300), pl(1, 0, 300, 400, 300)]
    const area = { x: 0, y: 0, w: 1000, h: 1000 }
    const segs = deriveSegments(ps, area, 0)
    checkSegments(segs, ps, area, 0)
    const vertical = segs.filter((s) => s.dir === 'v')
    expect(vertical).toHaveLength(1)
    expect(vertical[0]).toMatchObject({ x1: 400, type: 'full' })
    expect(lo(vertical[0])).toBe(0)
    expect(hi(vertical[0])).toBe(1000)
    expect(segs.every((s) => s.type === 'full')).toBe(true)
  })

  it('MaxRects and Skyline layouts on the benchmark and random jobs', () => {
    for (const job of allJobs) {
      for (const packer of [maxRectsPacker, skylinePacker]) {
        const settings: Settings = { ...job.settings, partialCuts: 'any', sort: 'area' }
        const layout = packer.pack(job.pieces, job.stock, settings)
        expect(validateLayout(layout, job.pieces, job.stock, settings)).toEqual([])
        for (const sheet of layout.sheets) {
          const area = usableRect(sheet, settings)
          const segs = deriveSegments(sheet.placements, area, settings.kerf, settings.minStopCut)
          checkSegments(segs, sheet.placements, area, settings.kerf)
          // Score, stats and drawing all read the same segments.
          const info = sheetSegments(sheet, settings)
          expect(sheetStats(sheet, settings).cutCount).toBe(info.segments.length)
        }
        const counts = countPartialCuts(layout, settings)
        const sum = (f: (s: ReturnType<typeof sheetSegments>) => number) =>
          layout.sheets.reduce((a, s) => a + f(sheetSegments(s, settings)), 0)
        expect(counts).toEqual({ stop: sum((s) => s.stop), plunge: sum((s) => s.plunge) })
      }
    }
  })
})

describe('sheetSegments', () => {
  it('uses the cut tree when the placements are guillotine', () => {
    const r = rng(7)
    for (let i = 0; i < 20; i++) {
      const area = { x: 0, y: 0, w: 2000, h: 1500 }
      const ps = randomGuillotineLayout(r, area, KERF)
      const job = singleSheetJob(2000, 1500, ps, null, { kerf: KERF, edgeTrim: 0, partialCuts: 'stop' })
      expect(validateLayout(job.layout, job.pieces, job.stock, job.settings)).toEqual([])
      const tree = buildCutTree(ps, area, KERF)
      expect(tree).not.toBeNull()
      const info = sheetSegments(job.layout.sheets[0], job.settings)
      expect(info.guillotine).toBe(true)
      expect(info.segments).toEqual(buildCutList(tree!))
      expect(info.segments.every((s) => s.type === 'full')).toBe(true)
      expect([info.stop, info.plunge, info.shortStops]).toEqual([0, 0, 0])
    }
  })

  it('counts stop cuts and flags ones shorter than the minimum', () => {
    const ok = pinwheelJob({ minStopCut: 500 })
    const info = sheetSegments(ok.layout.sheets[0], ok.settings)
    expect(info).toMatchObject({ guillotine: false, stop: 1, plunge: 0, shortStops: 0 })
    expect(sheetStats(ok.layout.sheets[0], ok.settings).cutCount).toBe(8)

    const short = pinwheelJob({ minStopCut: 7000 })
    expect(sheetSegments(short.layout.sheets[0], short.settings)).toMatchObject({ stop: 1, shortStops: 1 })
  })
})

describe('fitsPartialLevel', () => {
  it('off needs guillotine sheets; stop and any allow long-enough stop cuts', () => {
    for (const level of ['off', 'stop', 'any'] as const) {
      const job = pinwheelJob({ partialCuts: level, minStopCut: 500 })
      expect(validateLayout(job.layout, job.pieces, job.stock, job.settings, { requireTree: false })).toEqual(
        [],
      )
      expect(fitsPartialLevel(job.layout, job.settings)).toBe(level !== 'off')
      const short = pinwheelJob({ partialCuts: level, minStopCut: 7000 })
      expect(fitsPartialLevel(short.layout, short.settings)).toBe(false)
    }
  })

  it('accepts guillotine layouts at every level', () => {
    const ps = [pl(0, 0, 0, 400, 300), pl(1, 0, 330, 400, 300)]
    for (const level of ['off', 'stop', 'any'] as const) {
      const job = singleSheetJob(1000, 1000, ps, null, { kerf: KERF, edgeTrim: 0, partialCuts: level })
      expect(validateLayout(job.layout, job.pieces, job.stock, job.settings, { requireTree: false })).toEqual(
        [],
      )
      expect(fitsPartialLevel(job.layout, job.settings)).toBe(true)
    }
  })
})

describe('scoring with partial cuts', () => {
  it('charges stop cuts as a share of all cuts', () => {
    const job = pinwheelJob({ minStopCut: 500 })
    expect(countPartialCuts(job.layout, job.settings)).toEqual({ stop: 1, plunge: 0 })
    const d = scoreDetails(job.layout, job.pieces, job.settings)
    expect(d.breakdown.stopCuts).toBe(1)
    expect(d.breakdown.plungeCuts).toBe(0)
    expect(d.breakdown.cutCount).toBe(8)
    const k = tieBreakScale(job.settings.weights)
    expect(d.contributions.stopCuts).toBeCloseTo(-k * job.settings.weights.stopCut * (1 / 8), 12)
    expect(d.contributions.plungeCuts).toBeCloseTo(0, 12)
  })
})
