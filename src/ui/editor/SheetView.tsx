/**
 * Draws one sheet to scale in SVG: pieces coloured by size with label and
 * dimensions, leftover panels hatched (scrap darker). Read-only.
 */
import { useId } from 'react'
import type { PieceStyle } from '../../pieceStyle'
import type { Piece, Rect, Sheet } from '../../types'
import { formatMm } from '../../units'
import './sheetView.css'

export interface LeftoverRect extends Rect {
  scrap: boolean
}

export interface SheetViewProps {
  sheet: Sheet
  pieces: Map<string, Piece>
  styles: Map<string, PieceStyle>
  leftovers?: LeftoverRect[]
  edgeTrim?: number
  /** Piece id whose instances are highlighted on every sheet. */
  highlightPieceId?: string | null
  onHoverPiece?(pieceId: string | null): void
  /** Rendered width in CSS px; height follows the sheet's aspect ratio. */
  width?: number
  title?: string
}

export function SheetView({
  sheet,
  pieces,
  styles,
  leftovers = [],
  edgeTrim = 0,
  highlightPieceId,
  onHoverPiece,
  width = 360,
  title,
}: SheetViewProps) {
  const hatchId = useId()
  const scrapId = useId()
  // Text size: about 1/40 of the sheet's shorter side, scaled down to fit pieces.
  const base = Math.min(sheet.w, sheet.h) / 22
  const height = (width * sheet.h) / sheet.w

  return (
    <svg
      className="sheet-view"
      viewBox={`0 0 ${sheet.w} ${sheet.h}`}
      width={width}
      height={height}
      role="img"
      aria-label={title ?? `Sheet ${formatMm(sheet.w)} × ${formatMm(sheet.h)} mm`}
    >
      <defs>
        <pattern
          id={hatchId}
          patternUnits="userSpaceOnUse"
          width={base * 0.6}
          height={base * 0.6}
          patternTransform="rotate(45)"
        >
          <rect width={base * 0.6} height={base * 0.6} fill="#f3f4f6" />
          <line x1="0" y1="0" x2="0" y2={base * 0.6} stroke="#b0b7c3" strokeWidth={base * 0.08} />
        </pattern>
        <pattern
          id={scrapId}
          patternUnits="userSpaceOnUse"
          width={base * 0.4}
          height={base * 0.4}
          patternTransform="rotate(45)"
        >
          <rect width={base * 0.4} height={base * 0.4} fill="#9aa5b1" />
          <line x1="0" y1="0" x2="0" y2={base * 0.4} stroke="#616e7c" strokeWidth={base * 0.1} />
        </pattern>
      </defs>
      <rect className="sheet-bg" x={0} y={0} width={sheet.w} height={sheet.h} />
      {edgeTrim > 0 && (
        <rect
          className="sheet-trim"
          x={edgeTrim}
          y={edgeTrim}
          width={sheet.w - 2 * edgeTrim}
          height={sheet.h - 2 * edgeTrim}
        />
      )}
      {leftovers
        .filter((r) => r.w > 0 && r.h > 0)
        .map((r, i) => {
          const fs = Math.min(base * 0.8, r.w / 6, r.h / 2.2)
          return (
            <g key={`l${i}`} className={r.scrap ? 'leftover scrap' : 'leftover'}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={`url(#${r.scrap ? scrapId : hatchId})`} />
              {!r.scrap && fs > base * 0.25 && (
                <text x={r.x + r.w / 2} y={r.y + r.h / 2} fontSize={fs} className="leftover-label">
                  {formatMm(r.w)} × {formatMm(r.h)}
                </text>
              )}
            </g>
          )
        })}
      {sheet.placements.map((p) => {
        const piece = pieces.get(p.pieceId)
        const style = styles.get(p.pieceId)
        const label = piece?.label ? `${style?.letter} ${piece.label}` : (style?.letter ?? '')
        const dims = `${formatMm(p.w)} × ${formatMm(p.h)}`
        const fs = Math.max(0, Math.min(base, p.w / (Math.max(dims.length, label.length) * 0.62), p.h / 2.6))
        const hl = highlightPieceId === p.pieceId
        return (
          <g
            key={p.uid}
            className={`piece${hl ? ' highlight' : ''}`}
            onPointerEnter={() => onHoverPiece?.(p.pieceId)}
            onPointerLeave={() => onHoverPiece?.(null)}
          >
            <rect x={p.x} y={p.y} width={p.w} height={p.h} fill={style?.color ?? '#ccc'} />
            {fs > base * 0.2 && (
              <>
                <text x={p.x + p.w / 2} y={p.y + p.h / 2 - fs * 0.55} fontSize={fs} className="piece-label">
                  {label}
                </text>
                <text
                  x={p.x + p.w / 2}
                  y={p.y + p.h / 2 + fs * 0.65}
                  fontSize={fs * 0.9}
                  className="piece-dims"
                >
                  {dims}
                </text>
              </>
            )}
            <title>
              {piece?.label ? `${piece.label}: ` : ''}
              {dims} mm{p.rotated ? ' (rotated)' : ''}
            </title>
          </g>
        )
      })}
      <rect className="sheet-outline" x={0} y={0} width={sheet.w} height={sheet.h} />
    </svg>
  )
}
