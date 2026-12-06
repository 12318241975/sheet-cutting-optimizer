/** Drawing helpers shared by the read-only sheet view and the editor. */
import type { PieceStyle } from '../../pieceStyle'
import type { Piece, Rect } from '../../types'
import { formatMm } from '../../units'

/** Base text size for a sheet: about 1/22 of its shorter side. */
export const baseFontSize = (sheet: { w: number; h: number }) => Math.min(sheet.w, sheet.h) / 22

export interface PieceText {
  label: string
  dims: string
  /** Font size in sheet units; 0 hides the text. */
  fontSize: number
}

/** Label ("A side panel") and dimensions text, shrunk to fit the piece. */
export function pieceText(
  r: Rect,
  piece: Piece | undefined,
  style: PieceStyle | undefined,
  base: number,
): PieceText {
  // Only the letter is drawn on the piece; sizes and names are in the legend.
  const label = style?.letter ?? (piece?.label || '')
  const dims = `${formatMm(r.w)} × ${formatMm(r.h)}`
  const fs = Math.max(0, Math.min(base * 1.6, r.w / (Math.max(1, label.length) * 0.75), r.h / 1.4))
  return { label, dims, fontSize: fs > base * 0.2 ? fs : 0 }
}

/** Size key shared by pieces of the same size in either orientation. */
export const sizeKey = (p: { w: number; h: number }) => `${Math.min(p.w, p.h)}x${Math.max(p.w, p.h)}`
