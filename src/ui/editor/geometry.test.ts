import { describe, expect, it } from 'vitest'
import type { Rect } from '../../types'
import {
  findFreeSpot,
  fixEdgeGaps,
  groupValid,
  nearestValid,
  resolveDrop,
  separated,
  snapGroup,
  toGroup,
  type Member,
} from './geometry'

const area: Rect = { x: 0, y: 0, w: 10000, h: 5000 }
const kerf = 30
const one = (w: number, h: number): Member[] => [{ ox: 0, oy: 0, w, h }]

describe('snapGroup', () => {
  const left: Rect = { x: 0, y: 0, w: 3000, h: 2000 }

  it('snaps to a neighbour with kerf spacing', () => {
    // 1 mm too close (inside the kerf) and 1 mm too far both land exactly one kerf away.
    for (const x of [3020, 3040]) {
      const at = snapGroup(one(1000, 1000), { x, y: 500 }, [left], area, kerf, 50)
      expect(at.x).toBe(3030)
    }
  })

  it('snaps to the usable-area edge', () => {
    const trimmed: Rect = { x: 100, y: 100, w: 9800, h: 4800 }
    const at = snapGroup(one(1000, 1000), { x: 140, y: 3870 }, [], trimmed, kerf, 50)
    expect(at).toEqual({ x: 100, y: 3900 }) // bottom edge 4900 - 1000
  })

  it('removes sub-kerf gaps at edges even with a zero snap distance', () => {
    const at = snapGroup(one(1000, 1000), { x: 25, y: 8975 - 5000 }, [], area, kerf, 0)
    expect(at).toEqual({ x: 0, y: 4000 })
  })

  it('leaves the piece alone when nothing is within reach', () => {
    const at = snapGroup(one(1000, 1000), { x: 5000, y: 2000 }, [left], area, kerf, 50)
    expect(at).toEqual({ x: 5000, y: 2000 })
  })

  it('snaps a group by any of its members', () => {
    const g = toGroup([
      { x: 6000, y: 3000, w: 500, h: 500 },
      { x: 6530, y: 3000, w: 500, h: 500 },
    ])
    const at = snapGroup(g.members, { x: 3045, y: 1000 }, [left], area, kerf, 50)
    expect(at.x).toBe(3030)
  })
})

describe('fixEdgeGaps', () => {
  it('pushes the group flush when 0 < gap ≤ kerf', () => {
    expect(fixEdgeGaps(one(100, 100), { x: 30, y: 10000 - 100 - 5000 }, area, kerf)).toEqual({
      x: 0,
      y: 4900,
    })
    expect(fixEdgeGaps(one(100, 100), { x: 31, y: 200 }, area, kerf)).toEqual({ x: 31, y: 200 })
    expect(fixEdgeGaps(one(100, 100), { x: 10000 - 100 - 10, y: 200 }, area, kerf)).toEqual({
      x: 9900,
      y: 200,
    })
  })
})

describe('resolveDrop', () => {
  const a: Rect = { x: 0, y: 0, w: 3000, h: 2000 }

  it('rejects a spot on top of another piece, moving to the nearest free one', () => {
    const res = resolveDrop(one(1000, 1000), { x: 2500, y: 500 }, [a], area, kerf, 50, 2000)
    expect(res).not.toBeNull()
    expect(res!.adjusted).toBe(true)
    expect(groupValid(one(1000, 1000), res!.at, [a], area, kerf)).toBe(true)
    // Nearest: slide right to a kerf past `a`.
    expect(res!.at).toEqual({ x: 3030, y: 500 })
  })

  it('returns null when no free spot is within reach', () => {
    expect(resolveDrop(one(1000, 1000), { x: 1000, y: 500 }, [a], area, kerf, 50, 100)).toBeNull()
  })

  it('accepts a free spot as is', () => {
    const res = resolveDrop(one(1000, 1000), { x: 5000, y: 2000 }, [a], area, kerf, 50, 2000)
    expect(res).toEqual({ at: { x: 5000, y: 2000 }, adjusted: false })
  })

  it('never returns a spot off the sheet', () => {
    const res = nearestValid(one(1000, 1000), { x: 9500, y: 4500 }, [], area, kerf, 2000)
    expect(res).toEqual({ x: 9000, y: 4000 })
  })
})

describe('findFreeSpot', () => {
  it('finds the top-left-most free spot, a kerf past existing pieces', () => {
    const obstacles: Rect[] = [{ x: 0, y: 0, w: 3000, h: 5000 }]
    const at = findFreeSpot(1000, 1000, obstacles, area, kerf)
    expect(at).toEqual({ x: 3030, y: 0 })
    expect(separated({ ...at!, w: 1000, h: 1000 }, obstacles[0], kerf)).toBe(true)
  })

  it('returns null when the piece does not fit', () => {
    expect(findFreeSpot(10001, 10, [], area, kerf)).toBeNull()
  })
})

describe('neighbour snapping', () => {
  it('ignores pieces that do not face the dragged one', () => {
    const below: Rect = { x: 0, y: 0, w: 3000, h: 2000 }
    // Far to the right of `below`: its bottom edge is not a neighbour target.
    expect(snapGroup(one(1000, 1000), { x: 6000, y: 2020 }, [below], area, kerf, 50)).toEqual({
      x: 6000,
      y: 2020,
    })
    // Right under it: it is.
    expect(snapGroup(one(1000, 1000), { x: 1000, y: 2020 }, [below], area, kerf, 50)).toEqual({
      x: 1000,
      y: 2030,
    })
  })
})

describe('performance', () => {
  it('a drag step (snap + validity) with 200 pieces stays well under a frame', () => {
    const big: Rect = { x: 0, y: 0, w: 24400, h: 12200 }
    const obstacles: Rect[] = []
    for (let i = 0; i < 20; i++)
      for (let j = 0; j < 10; j++) obstacles.push({ x: i * 1200, y: j * 1200, w: 1100, h: 1100 })
    const m = one(1100, 1100)
    const t0 = performance.now()
    for (let k = 0; k < 100; k++) {
      const at = snapGroup(m, { x: 37 * k, y: 23 * k }, obstacles, big, kerf, 80)
      groupValid(m, at, obstacles, big, kerf)
    }
    const perStep = (performance.now() - t0) / 100
    expect(perStep).toBeLessThan(4)
    // A drop that needs the nearest-spot search.
    const t1 = performance.now()
    resolveDrop(m, { x: 5000, y: 5000 }, obstacles, big, kerf, 80, 2000)
    expect(performance.now() - t1).toBeLessThan(100)
  })
})
