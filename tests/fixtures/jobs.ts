/**
 * Test jobs: the brief's benchmark plus 20 seeded random jobs.
 * Sizes are given in mm here and converted to 0.1 mm units.
 */
import { DEFAULT_SETTINGS, type Piece, type Settings, type SheetStock } from '../../src/types'
import { mmToLen } from '../../src/units'

export interface Job {
  name: string
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
}

export function piece(id: string, wMm: number, hMm: number, quantity: number, label?: string): Piece {
  return label === undefined
    ? { id, w: mmToLen(wMm), h: mmToLen(hMm), quantity }
    : { id, w: mmToLen(wMm), h: mmToLen(hMm), quantity, label }
}

export function sheet(id: string, wMm: number, hMm: number, quantity: number | null): SheetStock {
  return { id, w: mmToLen(wMm), h: mmToLen(hMm), quantity }
}

/** Brief: sheets 1220x2440x5, pieces 600x400x6, 300x300x12, 150x75x30, 900x200x4, kerf 3 mm. */
export const benchmark: Job = {
  name: 'benchmark',
  pieces: [
    piece('p1', 600, 400, 6),
    piece('p2', 300, 300, 12),
    piece('p3', 150, 75, 30),
    piece('p4', 900, 200, 4),
  ],
  stock: [sheet('s1', 1220, 2440, 5)],
  settings: { ...DEFAULT_SETTINGS, kerf: mmToLen(3) },
}

/** mulberry32: small seeded PRNG so random jobs are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A random job: 2–8 piece sizes, mixed stock, varied kerf / trim / rotation. */
export function randomJob(seed: number): Job {
  const r = rng(seed)
  const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
  const sizes = int(2, 8)
  const pieces: Piece[] = []
  for (let i = 0; i < sizes; i++) {
    const big = r() < 0.2
    const w = big ? int(600, 1300) : int(40, 700)
    const h = big ? int(300, 1000) : int(40, 700)
    const p = piece(`p${i + 1}`, w, h, int(1, 15))
    if (r() < 0.15) p.canRotate = false
    pieces.push(p)
  }
  // Occasionally a piece larger than every sheet.
  if (r() < 0.15) pieces.push(piece(`p${sizes + 1}`, 3000, 1500, 1))
  const stock: SheetStock[] = [sheet('s1', 1220, 2440, r() < 0.5 ? null : int(1, 4))]
  if (r() < 0.5) stock.push(sheet('s2', 1000, 2000, r() < 0.5 ? null : int(1, 3)))
  if (r() < 0.3) stock.push(sheet('s3', 600, 1200, int(1, 4)))
  const priorities = ['smallest-first', 'largest-first', 'listed'] as const
  return {
    name: `random-${seed}`,
    pieces,
    stock,
    settings: {
      ...DEFAULT_SETTINGS,
      kerf: mmToLen([0, 2, 3, 3, 4.5][int(0, 4)]),
      edgeTrim: mmToLen([0, 0, 5, 10][int(0, 3)]),
      allowRotation: r() < 0.8,
      sheetPriority: priorities[int(0, 2)],
    },
  }
}

export const randomJobs: Job[] = Array.from({ length: 20 }, (_, i) => randomJob(1000 + i))

export const allJobs: Job[] = [benchmark, ...randomJobs]
