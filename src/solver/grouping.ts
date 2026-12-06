/**
 * Block grouping pass (algorithm 3), for any FillSheet.
 *
 * Before placing, identical items (same piece) are merged into rectangular
 * blocks, e.g. 10 spacers → a 5×2 block with kerf between the pieces. The
 * inner fill places each block as one item. Afterwards every placed block is
 * expanded into its pieces, and its leaf in the cut tree is replaced by a
 * subtree that cuts the block into strips and the strips into pieces.
 */
import type { CutNode, Placement, Rect, Settings } from '../types'
import {
  fitsIn,
  leaf,
  place,
  resolveSort,
  sortItems,
  splitRect,
  type FillSheet,
  type Item,
  type SheetFill,
} from './common'

/** A block of identical items: `cols` × `rows` in the pieces' own orientation. */
export interface Block {
  /** The item handed to the inner fill. For a single piece, the piece itself. */
  item: Item
  /** The pieces in the block, row by row. */
  members: Item[]
  cols: number
  rows: number
}

const BLOCK_PREFIX = 'blk:'

function single(item: Item): Block {
  return { item, members: [item], cols: 1, rows: 1 }
}

/**
 * Best block shape for `n` items of w × h: the one that maximises
 * count × sqrt(short side ÷ long side) of the block (many pieces, compact
 * shape) and fits the area in an allowed orientation. Returns null when no
 * block of two or more fits.
 */
function bestShape(
  n: number,
  w: number,
  h: number,
  canRotate: boolean,
  area: Rect,
  kerf: number,
): { cols: number; rows: number } | null {
  let best: { cols: number; rows: number } | null = null
  let bestScore = 0
  let bestK = 0
  for (let c = 1; c <= n; c++) {
    const bw = c * w + (c - 1) * kerf
    if (bw > Math.max(area.w, area.h)) break
    for (let r = 1; c * r <= n; r++) {
      const k = c * r
      if (k < 2) continue
      const bh = r * h + (r - 1) * kerf
      if (!fitsIn({ w: bw, h: bh, canRotate }, area.w, area.h)) {
        if (bh > Math.max(area.w, area.h)) break
        continue
      }
      const score = k * Math.sqrt(Math.min(bw, bh) / Math.max(bw, bh))
      if (score > bestScore || (score === bestScore && k > bestK)) {
        best = { cols: c, rows: r }
        bestScore = score
        bestK = k
      }
    }
  }
  return best
}

/**
 * Merge identical items (same piece id) into rectangular blocks that fit the
 * usable area. Groups too large for one block, or not a rectangle, become
 * several blocks; a lone item stays a single item. Every input item is in
 * exactly one block.
 */
export function makeBlocks(items: Item[], area: Rect, settings: Settings): Block[] {
  const groups = new Map<string, Item[]>()
  for (const it of items) {
    const g = groups.get(it.pieceId)
    if (g) g.push(it)
    else groups.set(it.pieceId, [it])
  }
  const blocks: Block[] = []
  for (const members of groups.values()) {
    let rest = members
    while (rest.length > 0) {
      const first = rest[0]
      const shape =
        rest.length > 1
          ? bestShape(rest.length, first.w, first.h, first.canRotate, area, settings.kerf)
          : null
      if (!shape) {
        blocks.push(...rest.map(single))
        break
      }
      const k = shape.cols * shape.rows
      blocks.push({
        item: {
          ...first,
          uid: `${BLOCK_PREFIX}${first.uid}`,
          w: shape.cols * first.w + (shape.cols - 1) * settings.kerf,
          h: shape.rows * first.h + (shape.rows - 1) * settings.kerf,
        },
        members: rest.slice(0, k),
        cols: shape.cols,
        rows: shape.rows,
      })
      rest = rest.slice(k)
    }
  }
  return blocks
}

/**
 * The pieces of a placed block. Rotating a block rotates (transposes) every
 * piece in it.
 */
export function expandBlock(block: Block, at: Placement, kerf: number): Placement[] {
  if (block.members.length === 1 && block.item === block.members[0]) return [at]
  const out: Placement[] = []
  const { w, h } = block.members[0]
  for (let j = 0; j < block.rows; j++) {
    for (let i = 0; i < block.cols; i++) {
      const m = block.members[j * block.cols + i]
      const nx = i * (w + kerf)
      const ny = j * (h + kerf)
      out.push(at.rotated ? place(m, at.x + ny, at.y + nx, true) : place(m, at.x + nx, at.y + ny, false))
    }
  }
  return out
}

/**
 * A cut subtree for a block rect holding a grid of equal pieces: cut it into
 * strips (horizontal cuts), then each strip into pieces.
 */
export function blockTree(r: Rect, pieces: Placement[], kerf: number): CutNode {
  const at = new Map(pieces.map((p) => [`${p.x},${p.y}`, p]))
  const pw = pieces[0].w
  const ph = pieces[0].h
  const cutAll = (rect: Rect, dir: 'h' | 'v', size: number, cell: (sub: Rect) => CutNode): CutNode => {
    const len = dir === 'h' ? rect.h : rect.w
    if (size >= len) return cell(rect)
    const start = dir === 'h' ? rect.y : rect.x
    const [a, b] = splitRect(rect, dir, start + size, kerf)
    return {
      kind: 'split',
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      dir,
      at: start + size,
      children: [cell(a), b.w > 0 && b.h > 0 ? cutAll(b, dir, size, cell) : leaf(b)],
    }
  }
  return cutAll(r, 'h', ph, (row) =>
    cutAll(row, 'v', pw, (c) => {
      const p = at.get(`${c.x},${c.y}`)
      return leaf(c, p?.uid)
    }),
  )
}

function replaceLeaves(n: CutNode, subtree: Map<string, (r: Rect) => CutNode>): CutNode {
  if (n.kind === 'leaf') {
    const f = n.placementUid === undefined ? undefined : subtree.get(n.placementUid)
    return f ? f(n) : n
  }
  return {
    ...n,
    children: [replaceLeaves(n.children[0], subtree), replaceLeaves(n.children[1], subtree)],
  }
}

/** Expand the blocks of an inner fill result into pieces. */
function expand(inner: SheetFill, blocks: Map<string, Block>, kerf: number): SheetFill {
  const placements: Placement[] = []
  const subtree = new Map<string, (r: Rect) => CutNode>()
  for (const p of inner.placements) {
    const b = blocks.get(p.uid)
    if (!b) {
      placements.push(p)
      continue
    }
    const ps = expandBlock(b, p, kerf)
    placements.push(...ps)
    if (b.members.length > 1) subtree.set(p.uid, (r) => blockTree(r, ps, kerf))
  }
  return { placements, cutTree: inner.cutTree && replaceLeaves(inner.cutTree, subtree) }
}

const placedArea = (f: SheetFill) => f.placements.reduce((a, p) => a + p.w * p.h, 0)

/**
 * Wrap a FillSheet with the block grouping pass. If some blocks do not fit,
 * the fill is run again with those blocks broken back into single pieces,
 * and once more without blocks at all; the result with the most placed area
 * is kept (ties prefer the grouped one).
 */
export function withBlockGrouping(fill: FillSheet): FillSheet {
  return (area, items, settings, stock) => {
    const blocks = makeBlocks(items, area, settings)
    if (blocks.every((b) => b.members.length === 1)) return fill(area, items, settings, stock)
    const method = resolveSort(settings)
    const run = (bs: Block[]) => {
      const inner = fill(
        area,
        sortItems(
          bs.map((b) => b.item),
          method,
        ),
        settings,
        stock,
      )
      return { inner, result: expand(inner, new Map(bs.map((b) => [b.item.uid, b])), settings.kerf) }
    }
    const first = run(blocks)
    const candidates = [first.result]
    if (first.result.placements.length < items.length) {
      const placed = new Set(first.inner.placements.map((p) => p.uid))
      const missing = (b: Block) => b.members.length > 1 && !placed.has(b.item.uid)
      if (blocks.some(missing))
        candidates.push(run(blocks.flatMap((b) => (missing(b) ? b.members.map(single) : [b]))).result)
      // Blocks must not cost material: the plain fill is the fallback.
      candidates.push(fill(area, items, settings, stock))
    }
    // Most placed area wins; ties keep the earlier (more grouped) candidate.
    return candidates.reduce((a, b) => (placedArea(b) > placedArea(a) ? b : a))
  }
}
