/**
 * One sheet in the editor, drawn to scale in SVG. Has no event handlers of
 * its own: LayoutEditor delegates pointer and key events by `data-uid` /
 * `data-sheet` attributes. Pieces are memoised so a drag re-renders only the
 * preview, not 200 pieces.
 */
import { memo, useId } from 'react'
import type { PieceStyle } from '../../pieceStyle'
import type { Piece, Placement, Rect, Sheet } from '../../types'
import { formatMm } from '../../units'
import { baseFontSize, pieceText, sizeKey } from './draw'
import type { Issue } from './edit'
import { LeftoverLayer, SheetPatterns, TrimOutline, type LeftoverRect } from './SheetParts'

export interface PreviewRect extends Rect {
  uid: string
  pieceId: string
}

export interface SheetPreview {
  rects: PreviewRect[]
  valid: boolean
}

export interface EditorSheetProps {
  sheet: Sheet
  /** 0-based position, for labels. */
  index: number
  /** CSS px per unit. */
  scale: number
  pieceById: ReadonlyMap<string, Piece>
  styles: Map<string, PieceStyle>
  /** Size key (see draw.sizeKey) highlighted on every sheet. */
  highlightKey: string | null
  selected: ReadonlySet<string>
  issues: ReadonlyMap<string, Issue>
  /** Uids being dragged: drawn faded in place. */
  dragging: ReadonlySet<string> | null
  /** Where the dragged pieces would land on this sheet. */
  preview: SheetPreview | null
  /** Rubber-band selection rectangle on this sheet. */
  box: Rect | null
  leftovers: readonly LeftoverRect[]
  edgeTrim: number
  /** True when partial cuts are off and this sheet is not guillotine-cuttable. */
  warn: boolean
  svgRef(sheetId: string, el: SVGSVGElement | null): void
}

interface PieceShapeProps {
  p: Placement
  piece: Piece | undefined
  style: PieceStyle | undefined
  base: number
  selected: boolean
  issue: Issue | undefined
  highlight: boolean
  ghost: boolean
}

const PieceShape = memo(function PieceShape({
  p,
  piece,
  style,
  base,
  selected,
  issue,
  highlight,
  ghost,
}: PieceShapeProps) {
  const t = pieceText(p, piece, style, base)
  const cls = ['piece']
  if (selected) cls.push('selected')
  if (issue) cls.push('invalid')
  if (highlight) cls.push('highlight')
  if (ghost) cls.push('ghost')
  if (p.locked) cls.push('locked')
  const name = `${piece?.label ? `${piece.label} ` : ''}${t.dims} mm`
  return (
    <g
      className={cls.join(' ')}
      data-uid={p.uid}
      data-piece={p.pieceId}
      tabIndex={0}
      role="button"
      aria-pressed={selected}
      aria-label={`${style?.letter ?? ''} ${name}${p.rotated ? ', rotated' : ''}${p.locked ? ', locked' : ''}${
        issue === 'overlap' ? ', overlaps another piece' : issue === 'outside' ? ', off the sheet' : ''
      }`}
    >
      <rect x={p.x} y={p.y} width={p.w} height={p.h} fill={style?.color ?? '#ccc'} />
      {issue && <rect className="invalid-fill" x={p.x} y={p.y} width={p.w} height={p.h} />}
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
      {p.locked && (
        <text
          x={p.x + Math.min(base * 0.5, p.w / 4)}
          y={p.y + Math.min(base * 0.5, p.h / 4)}
          fontSize={Math.min(base * 0.6, p.w / 3, p.h / 3)}
          className="lock-mark"
        >
          L
        </text>
      )}
      <title>
        {name}
        {p.rotated ? ' (rotated)' : ''}
        {p.locked ? ' (locked)' : ''}
      </title>
    </g>
  )
})

export const EditorSheet = memo(function EditorSheet({
  sheet,
  index,
  scale,
  pieceById,
  styles,
  highlightKey,
  selected,
  issues,
  dragging,
  preview,
  box,
  leftovers,
  edgeTrim,
  warn,
  svgRef,
}: EditorSheetProps) {
  const hatchId = useId()
  const scrapId = useId()
  const base = baseFontSize(sheet)
  return (
    <svg
      ref={(el) => svgRef(sheet.id, el)}
      className={`sheet-view editor-sheet${warn ? ' warn' : ''}`}
      data-sheet={sheet.id}
      viewBox={`0 0 ${sheet.w} ${sheet.h}`}
      width={sheet.w * scale}
      height={sheet.h * scale}
      role="group"
      aria-label={`Sheet ${index + 1}, ${formatMm(sheet.w)} × ${formatMm(sheet.h)} mm`}
    >
      <SheetPatterns hatchId={hatchId} scrapId={scrapId} base={base} />
      <rect className="sheet-bg" x={0} y={0} width={sheet.w} height={sheet.h} />
      <TrimOutline sheet={sheet} edgeTrim={edgeTrim} />
      <LeftoverLayer leftovers={leftovers} hatchId={hatchId} scrapId={scrapId} base={base} />
      {sheet.placements.map((p) => {
        const piece = pieceById.get(p.pieceId)
        return (
          <PieceShape
            key={p.uid}
            p={p}
            piece={piece}
            style={styles.get(p.pieceId)}
            base={base}
            selected={selected.has(p.uid)}
            issue={issues.get(p.uid)}
            highlight={highlightKey !== null && piece !== undefined && sizeKey(piece) === highlightKey}
            ghost={dragging?.has(p.uid) ?? false}
          />
        )
      })}
      {preview && (
        <g className={`drag-preview${preview.valid ? '' : ' invalid'}`} aria-hidden="true">
          {preview.rects.map((r) => (
            <rect
              key={r.uid}
              x={r.x}
              y={r.y}
              width={r.w}
              height={r.h}
              fill={styles.get(r.pieceId)?.color ?? '#ccc'}
            />
          ))}
        </g>
      )}
      {box && <rect className="select-box" x={box.x} y={box.y} width={box.w} height={box.h} />}
      <rect className="sheet-outline" x={0} y={0} width={sheet.w} height={sheet.h} />
    </svg>
  )
})
