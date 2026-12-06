/**
 * Per-piece-size colour and letter, shared by the sheet view and the export.
 * Pure: no React, no DOM.
 */
import type { Piece } from './types'

/** Distinct, light-enough hues so dark text stays readable on them. */
const PALETTE = [
  '#8ab6f9',
  '#f6b26b',
  '#93d3a2',
  '#f4a3b4',
  '#c5a3f4',
  '#f9e27d',
  '#7fd6d6',
  '#d9b38c',
  '#b5d67f',
  '#f7a07f',
  '#a3b8f4',
  '#e0a3d9',
]

export interface PieceStyle {
  color: string
  /** A, B, … Z, AA, AB, … */
  letter: string
}

export function letterFor(index: number): string {
  let s = ''
  let n = index
  do {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return s
}

/** Style by piece id, in input order. Pieces of the same size share a colour. */
export function pieceStyles(pieces: Piece[]): Map<string, PieceStyle> {
  const bySize = new Map<string, number>()
  const out = new Map<string, PieceStyle>()
  pieces.forEach((p) => {
    const key = `${Math.min(p.w, p.h)}x${Math.max(p.w, p.h)}`
    if (!bySize.has(key)) bySize.set(key, bySize.size)
    const i = bySize.get(key)!
    out.set(p.id, { color: PALETTE[i % PALETTE.length], letter: letterFor(i) })
  })
  return out
}
