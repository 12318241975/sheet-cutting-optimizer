/**
 * Cut list: turn a guillotine cut tree into ordered cut segments and the rows
 * of the export table.
 *
 * TODO(partial cuts): with partial cuts on, layouts have no cut tree. A later
 * step adds a builder that derives segments (type 'stop' / 'plunge') from the
 * placements by merging collinear piece edges. It should return the same
 * `CutSegment[]`, so the table rows and drawings work unchanged (split
 * `cutListRows` into a segment-based row builder at that point).
 */
import type { CutDirection, CutNode, CutSegment, Len, Sheet } from '../types'

type SplitNode = Extract<CutNode, { kind: 'split' }>

/** One row of the cut list table under the drawing. */
export interface CutRow {
  segment: CutSegment
  direction: 'horizontal' | 'vertical'
  /** Position of the cut line from the sheet's top ('h') or left ('v') edge. */
  distanceFromEdge: Len
  /** Length of the cut. */
  length: Len
  /** Far edge of the kerf band (distanceFromEdge + kerf, clamped to the panel). */
  kerfEnd: Len
  /** Uids of the placements this cut releases (a child that is a single piece). */
  resulting: string[]
}

/** Number of cuts (split nodes) in a tree. */
export function countCuts(tree: CutNode): number {
  return tree.kind === 'leaf' ? 0 : 1 + countCuts(tree.children[0]) + countCuts(tree.children[1])
}

/** Walk split nodes in pre-order with their level (1 + direction changes from the root). */
function walkSplits(tree: CutNode, visit: (n: SplitNode, level: number) => void): void {
  const go = (n: CutNode, parentDir: CutDirection | null, parentLevel: number) => {
    if (n.kind === 'leaf') return
    const level = parentDir === null ? 1 : parentDir === n.dir ? parentLevel : parentLevel + 1
    visit(n, level)
    go(n.children[0], n.dir, level)
    go(n.children[1], n.dir, level)
  }
  go(tree, null, 0)
}

function segmentOf(n: SplitNode, level: number): Omit<CutSegment, 'order'> {
  return n.dir === 'v'
    ? { dir: 'v', type: 'full', level, x1: n.at, y1: n.y, x2: n.at, y2: n.y + n.h }
    : { dir: 'h', type: 'full', level, x1: n.x, y1: n.at, x2: n.x + n.w, y2: n.at }
}

/**
 * Collect the split nodes in cutting order: all level-1 cuts, then level 2,
 * …; within a level in tree pre-order. Each cut thus comes after the cut that
 * released its panel.
 */
function orderedSplits(tree: CutNode): { node: SplitNode; level: number }[] {
  const all: { node: SplitNode; level: number; pre: number }[] = []
  walkSplits(tree, (node, level) => all.push({ node, level, pre: all.length }))
  all.sort((a, b) => a.level - b.level || a.pre - b.pre)
  return all
}

/** One full-length segment per split node, numbered in cutting order. */
export function buildCutList(tree: CutNode): CutSegment[] {
  return orderedSplits(tree).map(({ node, level }, i) => ({ order: i + 1, ...segmentOf(node, level) }))
}

/** Rows of the export table for one sheet. Empty when the sheet has no cut tree. */
export function cutListRows(sheet: Sheet, kerf: Len): CutRow[] {
  if (!sheet.cutTree) return []
  return orderedSplits(sheet.cutTree).map(({ node, level }, i) => {
    const segment: CutSegment = { order: i + 1, ...segmentOf(node, level) }
    const end = node.dir === 'v' ? node.x + node.w : node.y + node.h
    const resulting: string[] = []
    for (const c of node.children)
      if (c.kind === 'leaf' && c.placementUid !== undefined) resulting.push(c.placementUid)
    return {
      segment,
      direction: node.dir === 'v' ? 'vertical' : 'horizontal',
      distanceFromEdge: node.at,
      length: node.dir === 'v' ? node.h : node.w,
      kerfEnd: Math.min(node.at + kerf, end),
      resulting,
    }
  })
}
