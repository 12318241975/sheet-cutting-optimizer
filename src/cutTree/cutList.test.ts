import { describe, expect, it } from 'vitest'
import type { CutNode, Sheet } from '../types'
import { buildCutList, countCuts, cutListRows } from './index'

/*
 * Area 100 × 50, kerf 2.
 * root: v at 60 → A (0..60) | B (62..100)
 *   A: h at 20 → p1 | A2;  A2: h at 40 → p2 | leftover
 *   B: v at 99 → B1 | zero-size leftover (kerf eats the rest)
 *     B1: h at 30 → p3 | leftover
 */
const tree: CutNode = {
  kind: 'split',
  x: 0,
  y: 0,
  w: 100,
  h: 50,
  dir: 'v',
  at: 60,
  children: [
    {
      kind: 'split',
      x: 0,
      y: 0,
      w: 60,
      h: 50,
      dir: 'h',
      at: 20,
      children: [
        { kind: 'leaf', x: 0, y: 0, w: 60, h: 20, placementUid: 'q1#0' },
        {
          kind: 'split',
          x: 0,
          y: 22,
          w: 60,
          h: 28,
          dir: 'h',
          at: 40,
          children: [
            { kind: 'leaf', x: 0, y: 22, w: 60, h: 18, placementUid: 'q2#0' },
            { kind: 'leaf', x: 0, y: 42, w: 60, h: 8 },
          ],
        },
      ],
    },
    {
      kind: 'split',
      x: 62,
      y: 0,
      w: 38,
      h: 50,
      dir: 'v',
      at: 99,
      children: [
        {
          kind: 'split',
          x: 62,
          y: 0,
          w: 37,
          h: 50,
          dir: 'h',
          at: 30,
          children: [
            { kind: 'leaf', x: 62, y: 0, w: 37, h: 30, placementUid: 'q3#0' },
            { kind: 'leaf', x: 62, y: 32, w: 37, h: 18 },
          ],
        },
        { kind: 'leaf', x: 100, y: 0, w: 0, h: 50 },
      ],
    },
  ],
}

describe('buildCutList', () => {
  const list = buildCutList(tree)

  it('has one segment per split', () => {
    expect(list).toHaveLength(5)
    expect(countCuts(tree)).toBe(5)
    expect(countCuts({ kind: 'leaf', x: 0, y: 0, w: 1, h: 1 })).toBe(0)
    expect(buildCutList({ kind: 'leaf', x: 0, y: 0, w: 1, h: 1 })).toEqual([])
  })

  it('orders level 1 first, then by pre-order', () => {
    expect(list.map((s) => [s.order, s.level, s.dir, s.x1, s.y1])).toEqual([
      [1, 1, 'v', 60, 0],
      [2, 1, 'v', 99, 0],
      [3, 2, 'h', 0, 20],
      [4, 2, 'h', 0, 40],
      [5, 2, 'h', 62, 30],
    ])
    expect(list.every((s) => s.type === 'full')).toBe(true)
  })

  it('draws segments across the panel on the kerf leading edge', () => {
    expect(list[0]).toMatchObject({ x1: 60, y1: 0, x2: 60, y2: 50 })
    expect(list[1]).toMatchObject({ x1: 99, y1: 0, x2: 99, y2: 50 })
    expect(list[3]).toMatchObject({ x1: 0, y1: 40, x2: 60, y2: 40 })
    expect(list[4]).toMatchObject({ x1: 62, y1: 30, x2: 99, y2: 30 })
  })

  it('counts direction changes as levels', () => {
    const deep: CutNode = {
      kind: 'split',
      x: 0,
      y: 0,
      w: 10,
      h: 10,
      dir: 'h',
      at: 5,
      children: [
        {
          kind: 'split',
          x: 0,
          y: 0,
          w: 10,
          h: 5,
          dir: 'v',
          at: 5,
          children: [
            {
              kind: 'split',
              x: 0,
              y: 0,
              w: 5,
              h: 5,
              dir: 'h',
              at: 2,
              children: [
                { kind: 'leaf', x: 0, y: 0, w: 5, h: 2 },
                { kind: 'leaf', x: 0, y: 2, w: 5, h: 3 },
              ],
            },
            { kind: 'leaf', x: 5, y: 0, w: 5, h: 5 },
          ],
        },
        { kind: 'leaf', x: 0, y: 5, w: 10, h: 5 },
      ],
    }
    expect(buildCutList(deep).map((s) => s.level)).toEqual([1, 2, 3])
  })
})

describe('cutListRows', () => {
  const sheet: Sheet = {
    id: 'sheet-1',
    stockId: 's1',
    w: 100,
    h: 50,
    placements: [],
    cutTree: tree,
  }
  const rows = cutListRows(sheet, 2)

  it('gives direction, distance from edge, length and released pieces', () => {
    expect(
      rows.map((r) => [r.segment.order, r.direction, r.distanceFromEdge, r.length, r.resulting]),
    ).toEqual([
      [1, 'vertical', 60, 50, []],
      [2, 'vertical', 99, 50, []],
      [3, 'horizontal', 20, 60, ['q1#0']],
      [4, 'horizontal', 40, 60, ['q2#0']],
      [5, 'horizontal', 30, 37, ['q3#0']],
    ])
    expect(rows[0].kerfEnd).toBe(62)
  })

  it('is empty without a tree', () => {
    expect(cutListRows({ ...sheet, cutTree: null }, 2)).toEqual([])
  })
})
