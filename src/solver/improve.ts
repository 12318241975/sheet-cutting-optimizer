/**
 * Randomized improvement (algorithm 4).
 *
 * Starting from a portfolio layout, mutate the piece order and the piece
 * orientations and re-pack with the same algorithm (and block grouping) that
 * produced the layout. A mutation is kept when it scores at least as well as
 * the current one (so the search can drift across plateaus); the best layout
 * seen is returned, so the result is never worse than the input.
 *
 * Mutations:
 * - swap two neighbours in the order,
 * - move a run of identical pieces (one piece line) to another position,
 * - swap two random pieces,
 * - fix the orientation of one piece line (as given / turned / free again).
 * Orientation is per piece line, never per instance, so block grouping
 * always sees identical items.
 *
 * Deterministic for a given seed and iteration count (mulberry32 RNG).
 */
import { fitsPartialLevel } from '../cutTree'
import type { AlgorithmId, Layout, Piece, Placement, Settings, SheetStock } from '../types'
import {
  canRotate,
  expandItems,
  packSheets,
  sortItems,
  usableArea,
  type FillSheet,
  type Item,
} from './common'
import { withBlockGrouping } from './grouping'
import { fillGuillotine } from './guillotine'
import { fillMaxRects } from './maxrects'
import { scoreLayout } from './scoring'
import { fillSkyline } from './skyline'
import { fillStrip } from './strip'

/** Fill functions by algorithm. */
export const DEFAULT_FILLS: Partial<Record<AlgorithmId, FillSheet>> = {
  strip: fillStrip,
  guillotine: fillGuillotine,
  maxrects: fillMaxRects,
  skyline: fillSkyline,
}

export interface ImproveOptions {
  /** Time budget in ms. Defaults to settings.improveMs. */
  timeMs?: number
  /** Stop after this many re-packs (for deterministic tests). */
  maxIterations?: number
  seed?: number
  /** Clock, ms. Defaults to performance.now / Date.now. */
  now?: () => number
  /** Called now and then with the elapsed share of the budget, 0–1. */
  onProgress?: (fraction: number) => void
  fills?: Partial<Record<AlgorithmId, FillSheet>>
}

export interface ImproveResult {
  /** The best layout found (the input itself if nothing beat it), with score. */
  layout: Layout
  improved: boolean
  iterations: number
}

type Orientation = 'free' | 'as-given' | 'turned'

interface Genome {
  order: Item[]
  orient: Map<string, Orientation>
}

/** mulberry32. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const defaultNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

export function improveLayout(
  base: Layout,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  opts: ImproveOptions = {},
): ImproveResult {
  const fills = { ...DEFAULT_FILLS, ...opts.fills }
  const baseFill = fills[base.algorithm]
  const baseScore = base.score ?? scoreLayout(base, pieces, settings, { stock })
  const start = { layout: { ...base, score: baseScore }, improved: false, iterations: 0 }
  const timeMs = opts.timeMs ?? settings.improveMs
  const maxIterations = opts.maxIterations ?? Infinity
  if (!baseFill || timeMs <= 0 || maxIterations <= 0) return start
  if (base.sheets.length === 0) return start

  const runSettings: Settings = {
    ...settings,
    sort: 'input',
    allowRotation: base.rotation,
    blockGrouping: base.blockGrouping,
  }
  const fill = base.blockGrouping ? withBlockGrouping(baseFill) : baseFill
  const rand = seededRandom(opts.seed ?? 1)
  const now = opts.now ?? defaultNow
  const t0 = now()

  // Piece lines whose orientation may be fixed: rotatable, not square, and
  // fitting the largest usable sheet both ways (so fixing never strands one).
  const areas = stock.map((s) => usableArea(s, settings))
  const fitsSomewhere = (w: number, h: number) => areas.some((a) => w <= a.w && h <= a.h)
  const turnable = pieces
    .filter(
      (p) => canRotate(p, runSettings) && p.w !== p.h && fitsSomewhere(p.w, p.h) && fitsSomewhere(p.h, p.w),
    )
    .map((p) => p.id)

  const evaluate = (g: Genome): Layout => {
    const rank = new Map(g.order.map((it, i) => [it.uid, i]))
    const wrapped: FillSheet = (area, items, s, st) => {
      const prepared = items.map((it): Item => {
        const index = rank.get(it.uid) ?? it.index
        const o = g.orient.get(it.pieceId) ?? 'free'
        if (o === 'free') return { ...it, index }
        if (o === 'turned') return { ...it, w: it.h, h: it.w, canRotate: false, index }
        return { ...it, canRotate: false, index }
      })
      prepared.sort((a, b) => a.index - b.index)
      const res = fill(area, prepared, s, st)
      const flip = (p: Placement): Placement =>
        g.orient.get(p.pieceId) === 'turned' ? { ...p, rotated: !p.rotated } : p
      return { placements: res.placements.map(flip), cutTree: res.cutTree }
    }
    const layout = packSheets(base.algorithm, pieces, stock, runSettings, wrapped)
    const out: Layout = {
      ...layout,
      sort: base.sort,
      rotation: base.rotation,
      blockGrouping: base.blockGrouping,
    }
    out.score = scoreLayout(out, pieces, settings, { stock })
    return out
  }

  const mutate = (g: Genome): Genome => {
    const order = [...g.order]
    const orient = new Map(g.orient)
    const n = order.length
    const kind = Math.floor(rand() * 4)
    if (kind === 3 && turnable.length > 0) {
      const id = turnable[Math.floor(rand() * turnable.length)]
      const cur = orient.get(id) ?? 'free'
      const next: Orientation[] = (['free', 'as-given', 'turned'] as Orientation[]).filter((o) => o !== cur)
      orient.set(id, next[Math.floor(rand() * 2)])
    } else if (kind === 1 && n > 1) {
      // Move the run of identical pieces around a random item.
      const i = Math.floor(rand() * n)
      const id = order[i].pieceId
      let a = i
      let b = i
      while (a > 0 && order[a - 1].pieceId === id) a--
      while (b < n - 1 && order[b + 1].pieceId === id) b++
      const run = order.splice(a, b - a + 1)
      const to = Math.floor(rand() * (order.length + 1))
      order.splice(to, 0, ...run)
    } else if (kind === 2 && n > 1) {
      const i = Math.floor(rand() * n)
      const j = Math.floor(rand() * n)
      ;[order[i], order[j]] = [order[j], order[i]]
    } else if (n > 1) {
      const i = Math.floor(rand() * (n - 1))
      ;[order[i], order[i + 1]] = [order[i + 1], order[i]]
    }
    return { order, orient }
  }

  let current: Genome = {
    order: sortItems(expandItems(pieces, { ...settings, allowRotation: base.rotation }), base.sort),
    orient: new Map(),
  }
  let currentTotal = baseScore.total
  let best: Layout = start.layout
  let iterations = 0
  let lastReport = t0

  while (iterations < maxIterations) {
    const t = now()
    if (t - t0 >= timeMs) break
    if (opts.onProgress && t - lastReport >= 100) {
      opts.onProgress(Math.min(1, (t - t0) / timeMs))
      lastReport = t
    }
    const next = mutate(current)
    const layout = evaluate(next)
    iterations++
    // With partial cuts on, a re-pack may need more than the level allows: skip it.
    if (settings.partialCuts !== 'off' && !fitsPartialLevel(layout, settings)) continue
    const total = layout.score!.total
    if (total >= currentTotal) {
      current = next
      currentTotal = total
    }
    if (total > best.score!.total + 1e-12) best = layout
  }
  opts.onProgress?.(1)
  return { layout: best, improved: best !== start.layout, iterations }
}
