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
import type { Layout, Packer, Piece, Settings, SheetStock, SortMethod } from '../types'
import { guillotinePacker } from './guillotine'
import { improveLayout } from './improve'
import { scoreDetails, type ScoreContributions, type ScoreDetails } from './scoring'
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
 * Packers to run. With partial cuts on, MaxRects and Skyline join here once
 * they exist (`settings.partialCuts !== 'off'`); the guillotine packers
 * always run so options can be compared.
 */
export function defaultPackers(settings: Settings): Packer[] {
  void settings.partialCuts
  return [stripPacker, guillotinePacker]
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
 * Near-duplicate signature. The brief: "same pieces on the same sheets within
 * 1% utilization". Per sheet: stock id + sorted piece ids (instances of a
 * piece are interchangeable); sheets sorted; plus utilization rounded to 1%.
 * Because a one-sheet job would otherwise collapse into a single option, the
 * cut count and offcut quality (2% buckets) are part of the signature too:
 * layouts that also cut the same and leave the same offcuts look the same.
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
  const sc = layout.score
  const extra = sc
    ? `u${Math.round(sc.utilization * 100)}c${sc.cutCount}q${Math.round(sc.offcutQuality * 50)}`
    : ''
  return `${sheets}#${extra}#n${layout.unplaced.length}`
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

/** Keep the best candidate per signature; sorted best first. */
export function dedupe(cands: Candidate[]): Candidate[] {
  const bySig = new Map<string, Candidate>()
  for (const c of cands) {
    const old = bySig.get(c.signature)
    if (!old || compareCandidates(c, old) < 0) bySig.set(c.signature, c)
  }
  return [...bySig.values()].sort(compareCandidates)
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
    out.push(toCandidate(layout, pieces, stock, settings))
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
 * 4. Fill the remaining slots by total, first skipping candidates with the
 *    same sheet assignment and cut count as one already chosen.
 * Each label goes to its winner only. The result is sorted by total.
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
  const add = (c: Candidate, label: OptionLabel) => {
    if (!labels.has(c)) {
      if (chosen.length >= n) return
      labels.set(c, [])
      chosen.push(c)
    }
    labels.get(c)!.push(label)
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

  const assignment = (c: Candidate) => `${c.signature.split('#')[0]}#${b(c).cutCount}`
  for (const strict of [true, false]) {
    for (const c of sorted) {
      if (chosen.length >= n) break
      if (labels.has(c)) continue
      if (strict && chosen.some((o) => assignment(o) === assignment(c))) continue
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
