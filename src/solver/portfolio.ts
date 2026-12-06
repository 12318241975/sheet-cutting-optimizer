/**
 * The portfolio: run every algorithm × sort method × rotation × block
 * grouping, score each layout, drop near-duplicates, and pick the top N
 * distinct options with the standouts (best utilization, fewest cuts, best
 * offcuts, fewest sheets) represented.
 *
 * Also `runSolveJob`, the whole solve (portfolio, then the randomized
 * improvement pass) as a stream of messages. The Web Worker and the
 * synchronous fallback both run it.
 */
import type {
  CutNode,
  Layout,
  Packer,
  Piece,
  Placement,
  Rect,
  Settings,
  SheetStock,
  SortMethod,
} from '../types'
import { fitsPartialLevel } from '../cutTree'
import { guillotinePacker } from './guillotine'
import { improveLayout } from './improve'
import { maxRectsPacker } from './maxrects'
import { scoreDetails, type ScoreContributions, type ScoreDetails } from './scoring'
import { skylinePacker } from './skyline'
import { layoutStats, type LayoutStats } from './stats'
import { stripPacker } from './strip'

export const ALL_SORTS: SortMethod[] = [
  'area',
  'longest-side',
  'perimeter',
  'width-height',
  'height-width',
  'quantity',
  'input',
]

export type OptionLabel =
  | 'Best score'
  | 'Best utilization'
  | 'Fewest cuts'
  | 'Best offcuts'
  | 'Fewest sheets'
  | 'Best guillotine'
  | 'Improved'

/** One option shown to the user. */
export interface PortfolioOption {
  /** The layout, with `score` filled in. */
  layout: Layout
  labels: OptionLabel[]
  stats: LayoutStats
  /** Weighted contribution of each score term (they sum to score.total). */
  contributions: ScoreContributions
  /** Produced by the randomized improvement pass. */
  improved: boolean
}

export interface PortfolioResult {
  /** Best total first. */
  options: PortfolioOption[]
  /** Packer runs made. */
  runs: number
  /** Distinct layouts after dropping near-duplicates. */
  distinct: number
  ms: number
}

/** One run of the portfolio. */
export interface RunSpec {
  packer: Packer
  sort: SortMethod
  rotation: boolean
  blockGrouping: boolean
}

/** A scored, distinct layout. */
export interface Candidate {
  layout: Layout
  details: ScoreDetails
  signature: string
  improved?: boolean
}

export type ProgressFn = (fraction: number, label: string) => void

/**
 * Packers to run. With partial cuts on, MaxRects and Skyline join; the
 * guillotine packers always run (with the same runs as at Off), so the
 * options can be compared and loosening the level never loses a candidate.
 */
export function defaultPackers(settings: Settings): Packer[] {
  return settings.partialCuts === 'off'
    ? [stripPacker, guillotinePacker]
    : [stripPacker, guillotinePacker, maxRectsPacker, skylinePacker]
}

/**
 * May a layout be offered at the settings' partial-cuts level? At Off every
 * candidate is kept as before (the guillotine packers always build a tree).
 * With partial cuts on, layouts that need more than the level allows (plunge
 * cuts at Stop, or stop cuts shorter than the minimum) are dropped.
 */
export function allowedAtLevel(layout: Layout, settings: Settings): boolean {
  return settings.partialCuts === 'off' || fitsPartialLevel(layout, settings)
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/**
 * The runs: packers × sorts (only `settings.sort` if the user picked one) ×
 * rotation on/off (off only when rotation is allowed and some piece follows
 * the global rule and is not square) × block grouping on/off (only when
 * grouping is on and some piece has quantity ≥ 2).
 */
export function planRuns(pieces: Piece[], settings: Settings, packers: Packer[]): RunSpec[] {
  const sorts = settings.sort === 'all' ? ALL_SORTS : [settings.sort]
  const rotationMatters = pieces.some((p) => p.canRotate === undefined && p.w !== p.h)
  const rotations = settings.allowRotation ? (rotationMatters ? [true, false] : [true]) : [false]
  const groupingMatters = pieces.some((p) => p.quantity > 1)
  const groupings = settings.blockGrouping && groupingMatters ? [true, false] : [false]
  const runs: RunSpec[] = []
  for (const packer of packers)
    for (const sort of sorts)
      for (const rotation of rotations)
        for (const blockGrouping of groupings) runs.push({ packer, sort, rotation, blockGrouping })
  return runs
}

/**
 * Sheet-assignment signature: per sheet, stock id + sorted piece ids
 * (instances of a piece are interchangeable); sheets sorted; plus the
 * unplaced count. Equal signatures mean "the same pieces on the same sheets".
 */
export function layoutSignature(layout: Layout): string {
  const sheets = layout.sheets
    .map(
      (s) =>
        `${s.stockId}:${s.placements
          .map((p) => p.pieceId)
          .sort()
          .join(',')}`,
    )
    .sort()
    .join('|')
  return `${sheets}#n${layout.unplaced.length}`
}

/** Share of pieces placed elsewhere at or above which two layouts look different. */
export const VISIBLE_MOVED_SHARE = 0.3
/** Relative cut-count difference within which two layouts cut "the same". */
export const SAME_CUTS_SHARE = 0.1

type KeyBag = Map<string, number>

/** Per-layout data for the geometry comparison, computed once per layout. */
interface Shape {
  signature: string
  /** Sorted `stock:dir` of every sheet's first cut ('-' without a tree). */
  firstCuts: string
  /** Per sheet: stock id; placements keyed absolutely and within their strip. */
  sheets: { stockId: string; abs: KeyBag; strip: KeyBag }[]
  placed: number
}

const shapes = new WeakMap<Layout, Shape>()

const bagAdd = (bag: KeyBag, k: string) => bag.set(k, (bag.get(k) ?? 0) + 1)

/**
 * The first-level panels (strips) of a cut tree: the panels left by the
 * chain of cuts in the root's direction. A leaf root is one whole panel.
 */
function firstLevelPanels(root: CutNode): { dir: string; panels: Rect[] } {
  if (root.kind === 'leaf') return { dir: '-', panels: [root] }
  const dir = root.dir
  const panels: Rect[] = []
  const walk = (n: CutNode) => {
    if (n.kind === 'split' && n.dir === dir) {
      walk(n.children[0])
      walk(n.children[1])
    } else panels.push(n)
  }
  walk(root)
  return { dir, panels }
}

function shapeOf(layout: Layout): Shape {
  let s = shapes.get(layout)
  if (s) return s
  const sheets = layout.sheets.map((sh) => {
    const abs: KeyBag = new Map()
    const strip: KeyBag = new Map()
    const key = (p: Placement, ox: number, oy: number) => `${p.pieceId}@${p.x - ox},${p.y - oy},${p.w}x${p.h}`
    for (const p of sh.placements) bagAdd(abs, key(p, 0, 0))
    if (!sh.cutTree) {
      for (const [k, n] of abs) strip.set(k, n)
    } else {
      // Key each piece by its strip (direction + width) and its offset in it,
      // so the same strips in another order count as the same layout.
      const { dir, panels } = firstLevelPanels(sh.cutTree)
      for (const p of sh.placements) {
        const panel = panels.find(
          (r) => p.x >= r.x && p.y >= r.y && p.x + p.w <= r.x + r.w && p.y + p.h <= r.y + r.h,
        )
        if (!panel) bagAdd(strip, `?${key(p, 0, 0)}`)
        else bagAdd(strip, `${dir}${dir === 'h' ? panel.h : panel.w}|${key(p, panel.x, panel.y)}`)
      }
    }
    return { stockId: sh.stockId, abs, strip }
  })
  s = {
    signature: layoutSignature(layout),
    firstCuts: layout.sheets
      .map((sh) => `${sh.stockId}:${sh.cutTree?.kind === 'split' ? sh.cutTree.dir : '-'}`)
      .sort()
      .join(','),
    sheets,
    placed: layout.sheets.reduce((a, sh) => a + sh.placements.length, 0),
  }
  shapes.set(layout, s)
  return s
}

/** Share of pieces without a match, sheets paired greedily by stock and overlap. */
function unmatchedShare(sa: Shape, sb: Shape, bag: 'abs' | 'strip'): number {
  const total = Math.max(sa.placed, sb.placed)
  if (total === 0) return 0
  const used = new Set<number>()
  let same = 0
  for (const x of sa.sheets) {
    let bestJ = -1
    let bestN = -1
    sb.sheets.forEach((y, j) => {
      if (used.has(j) || y.stockId !== x.stockId) return
      let n = 0
      for (const [k, c] of x[bag]) n += Math.min(c, y[bag].get(k) ?? 0)
      if (n > bestN) {
        bestN = n
        bestJ = j
      }
    })
    if (bestJ >= 0) {
      used.add(bestJ)
      same += bestN
    }
  }
  return 1 - same / total
}

/**
 * Share of pieces placed differently between two layouts (0 = the same
 * picture, 1 = nothing in common). A piece counts as "in the same place" if
 * it sits at the same position and orientation on a matching sheet, or at
 * the same offset inside an identical first-level strip (so reordering the
 * strips, or the same placements under another cut plan, is not a change).
 * Sheets are paired greedily with the unused sheet of the same stock that
 * has the most pieces in common.
 */
export function movedShare(a: Layout, b: Layout): number {
  const sa = shapeOf(a)
  const sb = shapeOf(b)
  return Math.min(unmatchedShare(sa, sb, 'abs'), unmatchedShare(sa, sb, 'strip'))
}

/** At least 30% of the pieces sit elsewhere (see `movedShare`). */
export function visiblyDifferent(a: Layout, b: Layout): boolean {
  return movedShare(a, b) >= VISIBLE_MOVED_SHARE
}

/** Another first-cut direction on some sheet, or another algorithm. */
function differentStructure(a: Layout, b: Layout): boolean {
  return a.algorithm !== b.algorithm || shapeOf(a).firstCuts !== shapeOf(b).firstCuts
}

/**
 * Near-duplicates: the brief's "same pieces on the same sheets within 1%
 * utilization", narrowed so a one-sheet job still offers choices. Two
 * layouts are near-duplicates when all of these hold:
 * - same sheet assignment (stock + piece multiset per sheet, same unplaced);
 * - utilization within 1 point;
 * - cut counts within ±10% of the larger;
 * - not visibly different: under 30% of the pieces placed elsewhere
 *   (see `movedShare`).
 */
export function isNearDuplicate(a: Layout, b: Layout): boolean {
  const sa = a.score
  const sb = b.score
  if (!sa || !sb) return false
  if (shapeOf(a).signature !== shapeOf(b).signature) return false
  if (Math.abs(sa.utilization - sb.utilization) >= 0.01) return false
  const maxCuts = Math.max(sa.cutCount, sb.cutCount)
  if (Math.abs(sa.cutCount - sb.cutCount) > SAME_CUTS_SHARE * maxCuts) return false
  return !visiblyDifferent(a, b)
}

/** Higher first: fewer unplaced pieces, then higher total. */
export function compareCandidates(a: Candidate, b: Candidate): number {
  return a.details.unplaced - b.details.unplaced || b.details.breakdown.total - a.details.breakdown.total
}

/** Score a layout into a candidate. */
export function toCandidate(
  layout: Layout,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  improved = false,
): Candidate {
  const details = scoreDetails(layout, pieces, settings, { stock })
  const scored = { ...layout, score: details.breakdown }
  return { layout: scored, details, signature: layoutSignature(scored), improved }
}

/**
 * Drop near-duplicates, keeping the better of each pair; sorted best first.
 * Greedy in rank order: a candidate is kept unless it is a near-duplicate of
 * one already kept.
 */
export function dedupe(cands: Candidate[]): Candidate[] {
  const kept: Candidate[] = []
  for (const c of [...cands].sort(compareCandidates))
    if (!kept.some((k) => k.signature === c.signature && isNearDuplicate(k.layout, c.layout))) kept.push(c)
  return kept
}

/** Run every planned packer run; returns distinct candidates, best first. */
export function runCandidates(
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  onProgress?: ProgressFn,
  packers: Packer[] = defaultPackers(settings),
): Candidate[] {
  return runAll(pieces, stock, settings, onProgress, packers).candidates
}

function runAll(
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  onProgress: ProgressFn | undefined,
  packers: Packer[],
): { candidates: Candidate[]; runs: number } {
  const runs = planRuns(pieces, settings, packers)
  const out: Candidate[] = []
  onProgress?.(0, 'Starting')
  runs.forEach((r, i) => {
    const s: Settings = {
      ...settings,
      sort: r.sort,
      allowRotation: r.rotation,
      blockGrouping: r.blockGrouping,
    }
    const layout = r.packer.pack(pieces, stock, s)
    if (allowedAtLevel(layout, settings)) out.push(toCandidate(layout, pieces, stock, settings))
    onProgress?.((i + 1) / runs.length, `${r.packer.id} · ${r.sort}${r.rotation ? '' : ' · no rotation'}`)
  })
  return { candidates: dedupe(out), runs: runs.length }
}

const allGuillotine = (l: Layout) => l.sheets.every((s) => s.cutTree !== null || s.placements.length === 0)

/**
 * Pick up to `settings.optionsShown` options from distinct candidates.
 *
 * 1. The best total ("Best score").
 * 2. If some candidate is not guillotine-cuttable: the best guillotine one.
 * 3. The winner of each standout: best utilization, fewest cuts, best
 *    offcuts (highest Q − P), fewest sheets (only if fewer than the top
 *    option). Winners are taken among the candidates that place the most
 *    pieces; ties go to the higher total.
 * 4. Fill the remaining slots by total, only from candidates that place the
 *    most pieces and are visibly different from every option chosen so far
 *    (≥ 30% of pieces elsewhere, see `movedShare`): first those that also
 *    differ in structure (algorithm or first-cut direction), then the rest.
 * Fewer than N options are returned when there are not enough distinct
 * candidates. Each label goes to its winner only. The result is sorted by total.
 */
export function selectOptions(cands: Candidate[], settings: Settings): PortfolioOption[] {
  const n = Math.max(1, Math.min(6, Math.round(settings.optionsShown)))
  const sorted = [...cands].sort(compareCandidates)
  if (sorted.length === 0) return []
  const minUnplaced = sorted[0].details.unplaced
  const pool = sorted.filter((c) => c.details.unplaced === minUnplaced)
  const b = (c: Candidate) => c.details.breakdown
  const pick = (better: (a: Candidate, c: Candidate) => number): Candidate =>
    // pool is sorted by total, so a strict improvement keeps the higher total on ties.
    pool.reduce((best, c) => (better(c, best) > 1e-12 ? c : best))

  const top = pool[0]
  const labels = new Map<Candidate, OptionLabel[]>()
  const chosen: Candidate[] = []
  const add = (cand: Candidate, label: OptionLabel) => {
    // A near-copy of a chosen option: that option carries the label.
    const c = labels.has(cand) ? cand : (chosen.find((o) => isNearDuplicate(o.layout, cand.layout)) ?? cand)
    if (!labels.has(c)) {
      if (chosen.length >= n) return
      labels.set(c, [])
      chosen.push(c)
    }
    const l = labels.get(c)!
    if (!l.includes(label)) l.push(label)
  }
  add(top, 'Best score')
  if (pool.some((c) => !allGuillotine(c.layout))) {
    const g = pool.find((c) => allGuillotine(c.layout))
    if (g) add(g, 'Best guillotine')
  }
  add(
    pick((c, best) => b(c).utilization - b(best).utilization),
    'Best utilization',
  )
  add(
    pick((c, best) => b(best).cutCount - b(c).cutCount),
    'Fewest cuts',
  )
  const offcut = (c: Candidate) => b(c).offcutQuality - b(c).offcutPosition
  add(
    pick((c, best) => offcut(c) - offcut(best)),
    'Best offcuts',
  )
  const fewest = pick((c, best) => b(best).sheetsUsed - b(c).sheetsUsed)
  if (b(fewest).sheetsUsed < b(top).sheetsUsed) add(fewest, 'Fewest sheets')

  for (const strict of [true, false]) {
    for (const c of pool) {
      if (chosen.length >= n) break
      if (labels.has(c)) continue
      if (!chosen.every((o) => visiblyDifferent(o.layout, c.layout))) continue
      if (strict && !chosen.every((o) => differentStructure(o.layout, c.layout))) continue
      labels.set(c, [])
      chosen.push(c)
    }
  }

  return chosen.sort(compareCandidates).map((c) => {
    const l = labels.get(c)!
    if (c.improved) l.push('Improved')
    return {
      layout: c.layout,
      labels: l,
      stats: layoutStats(c.layout, settings),
      contributions: c.details.contributions,
      improved: c.improved === true,
    }
  })
}

/** Run the whole portfolio (no improvement pass) and select the options. */
export function runPortfolio(
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
  onProgress?: ProgressFn,
  packers: Packer[] = defaultPackers(settings),
): PortfolioResult {
  const t = now()
  const { candidates, runs } = runAll(pieces, stock, settings, onProgress, packers)
  return { options: selectOptions(candidates, settings), runs, distinct: candidates.length, ms: now() - t }
}

/* ---------- The solve job: portfolio, then improvement, as messages ---------- */

export interface SolveInput {
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
}

export type SolvePhase = 'portfolio' | 'improve'

export type SolveMessage =
  | { type: 'progress'; phase: SolvePhase; progress: number; label: string }
  /** First option set, as soon as the portfolio finishes. */
  | { type: 'result'; result: PortfolioResult }
  /** A better option set from the improvement pass. */
  | { type: 'improved'; result: PortfolioResult }
  | { type: 'done' }
  | { type: 'error'; message: string }

export interface SolveJobOptions {
  /** Run the improvement pass (settings.improveMs > 0). Default true. */
  improve?: boolean
  packers?: Packer[]
  seed?: number
}

/**
 * The whole solve as a message stream: progress (portfolio), result,
 * progress (improve), improved (only if the pass beat the best option),
 * done. Any exception becomes one 'error' message; nothing is thrown.
 */
export function runSolveJob(
  input: SolveInput,
  emit: (m: SolveMessage) => void,
  opts: SolveJobOptions = {},
): void {
  try {
    const { pieces, stock, settings } = input
    const t = now()
    const packers = opts.packers ?? defaultPackers(settings)
    const { candidates, runs } = runAll(
      pieces,
      stock,
      settings,
      (p, label) => emit({ type: 'progress', phase: 'portfolio', progress: p, label }),
      packers,
    )
    const result: PortfolioResult = {
      options: selectOptions(candidates, settings),
      runs,
      distinct: candidates.length,
      ms: now() - t,
    }
    emit({ type: 'result', result })

    if ((opts.improve ?? true) && settings.improveMs > 0 && candidates.length > 0) {
      emit({ type: 'progress', phase: 'improve', progress: 0, label: 'Improving…' })
      const best = candidates[0]
      const res = improveLayout(best.layout, pieces, stock, settings, {
        seed: opts.seed ?? 1,
        onProgress: (p) => emit({ type: 'progress', phase: 'improve', progress: p, label: 'Improving…' }),
      })
      if (res.improved) {
        const c = toCandidate(res.layout, pieces, stock, settings, true)
        if (compareCandidates(c, best) < 0) {
          const all = dedupe([c, ...candidates])
          emit({
            type: 'improved',
            result: {
              options: selectOptions(all, settings),
              runs: runs + res.iterations,
              distinct: all.length,
              ms: now() - t,
            },
          })
        }
      }
    }
    emit({ type: 'done' })
  } catch (e) {
    emit({ type: 'error', message: e instanceof Error ? e.message : String(e) })
  }
}

/** Wrap a single layout (e.g. from a loaded project) as an option card. */
export function optionFromLayout(
  layout: Layout,
  pieces: Piece[],
  stock: SheetStock[],
  settings: Settings,
): PortfolioOption {
  const details = scoreDetails(layout, pieces, settings, { stock })
  return {
    layout: { ...layout, score: details.breakdown },
    labels: [],
    stats: layoutStats(layout, settings),
    contributions: details.contributions,
    improved: false,
  }
}
