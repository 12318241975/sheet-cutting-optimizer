/**
 * Draws one sheet to scale in SVG: pieces coloured by size with label and
 * dimensions, leftover panels hatched (scrap darker). Read-only; the editable
 * version is LayoutEditor.
 */
import { useId } from 'react'
import type { PieceStyle } from '../../pieceStyle'
import type { Piece, Sheet } from '../../types'
import { formatMm } from '../../units'
import { baseFontSize, pieceText } from './draw'
import { LeftoverLayer, SheetPatterns, TrimOutline, type LeftoverRect } from './SheetParts'
import './sheetView.css'

export type { LeftoverRect } from './SheetParts'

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
  const base = baseFontSize(sheet)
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
      <SheetPatterns hatchId={hatchId} scrapId={scrapId} base={base} />
      <rect className="sheet-bg" x={0} y={0} width={sheet.w} height={sheet.h} />
      <TrimOutline sheet={sheet} edgeTrim={edgeTrim} />
      <LeftoverLayer leftovers={leftovers} hatchId={hatchId} scrapId={scrapId} base={base} />
      {sheet.placements.map((p) => {
        const piece = pieces.get(p.pieceId)
        const style = styles.get(p.pieceId)
        const t = pieceText(p, piece, style, base)
        const hl = highlightPieceId === p.pieceId
        return (
          <g
            key={p.uid}
            className={`piece${hl ? ' highlight' : ''}`}
            onPointerEnter={() => onHoverPiece?.(p.pieceId)}
            onPointerLeave={() => onHoverPiece?.(null)}
          >
            <rect x={p.x} y={p.y} width={p.w} height={p.h} fill={style?.color ?? '#ccc'} />
            {t.fontSize > 0 && (
              <>
                <text
                  x={p.x + p.w / 2}
                  y={p.y + p.h / 2 - t.fontSize * 0.55}
                  fontSize={t.fontSize}
                  className="piece-label"
                >
                  {t.label}
                </text>
                <text
                  x={p.x + p.w / 2}
                  y={p.y + p.h / 2 + t.fontSize * 0.65}
                  fontSize={t.fontSize * 0.9}
                  className="piece-dims"
                >
                  {t.dims}
                </text>
              </>
            )}
            <title>
              {piece?.label ? `${piece.label}: ` : ''}
              {t.dims} mm{p.rotated ? ' (rotated)' : ''}
            </title>
          </g>
        )
      })}
      <rect className="sheet-outline" x={0} y={0} width={sheet.w} height={sheet.h} />
    </svg>
  )
}
