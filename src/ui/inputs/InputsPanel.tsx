import { useMemo } from 'react'
import { applyRotationOverrides, findOversize, parsePieces, parseStock, pieceKey } from '../../parser'
import type { Settings } from '../../types'
import { formatMm } from '../../units'
import { LinedTextarea } from './LinedTextarea'
import './inputs.css'

export interface InputsPanelProps {
  piecesText: string
  stockText: string
  onPiecesTextChange(t: string): void
  onStockTextChange(t: string): void
  settings: Settings
  rotationOverrides: Record<string, boolean>
  onRotationOverridesChange(o: Record<string, boolean>): void
}

export const PIECES_PLACEHOLDER = '600x400x4, side panel\n300x300x10\n150x75x24, spacer'
export const STOCK_PLACEHOLDER = '1220x2440x3\n1000x2000x*'

export function InputsPanel({
  piecesText,
  stockText,
  onPiecesTextChange,
  onStockTextChange,
  settings,
  rotationOverrides,
  onRotationOverridesChange,
}: InputsPanelProps) {
  const piecesParse = useMemo(() => parsePieces(piecesText), [piecesText])
  const stockParse = useMemo(() => parseStock(stockText), [stockText])
  const pieces = useMemo(
    () => applyRotationOverrides(piecesParse.pieces, rotationOverrides),
    [piecesParse, rotationOverrides],
  )
  const oversize = useMemo(
    () => new Set(findOversize(pieces, stockParse.stock, settings)),
    [pieces, stockParse, settings],
  )
  const totalPieces = pieces.reduce((n, p) => n + p.quantity, 0)
  const sheetSummary = stockParse.stock.some((s) => s.quantity === null)
    ? 'unlimited sheets'
    : `${stockParse.stock.reduce((n, s) => n + (s.quantity ?? 0), 0)} sheets`

  return (
    <div className="inputs-panel">
      <LinedTextarea
        label="Required pieces"
        hint="length x width x quantity, label after a comma (mm)"
        value={piecesText}
        placeholder={PIECES_PLACEHOLDER}
        onChange={onPiecesTextChange}
        lines={piecesParse.lines}
      />

      {pieces.length > 0 && (
        <>
          <div className="inputs-summary">
            {totalPieces} {totalPieces === 1 ? 'piece' : 'pieces'} in {pieces.length}{' '}
            {pieces.length === 1 ? 'size' : 'sizes'}
          </div>
          {oversize.size > 0 && (
            <div className="inputs-warning" role="alert">
              {oversize.size} piece {oversize.size === 1 ? 'size is' : 'sizes are'} larger than every sheet
              and will stay unplaced.
            </div>
          )}
          <table className="inputs-preview" aria-label="Parsed pieces">
            <thead>
              <tr>
                <th>Size (mm)</th>
                <th>Qty</th>
                <th>Label</th>
                <th title="Untick for melamine-faced or veneered boards">Rotate</th>
              </tr>
            </thead>
            <tbody>
              {pieces.map((p) => {
                const key = pieceKey(p)
                const size = `${formatMm(p.w)} × ${formatMm(p.h)}`
                const rotate = p.canRotate ?? settings.allowRotation
                const big = oversize.has(p.id)
                return (
                  <tr key={p.id} className={big ? 'is-oversize' : undefined}>
                    <td>
                      {size}
                      {big && <div className="inputs-oversize">Larger than every sheet</div>}
                    </td>
                    <td className="num">{p.quantity}</td>
                    <td className="label">{p.label ?? ''}</td>
                    <td className="center">
                      <input
                        type="checkbox"
                        checked={rotate}
                        aria-label={`Can rotate ${size}${p.label ? ` ${p.label}` : ''}`}
                        onChange={(e) =>
                          onRotationOverridesChange({ ...rotationOverrides, [key]: e.target.checked })
                        }
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}

      <LinedTextarea
        label="Sheet inventory"
        hint="length x width x quantity (mm); quantity * = unlimited"
        value={stockText}
        placeholder={STOCK_PLACEHOLDER}
        onChange={onStockTextChange}
        lines={stockParse.lines}
      />
      {stockParse.stock.length > 0 && (
        <div className="inputs-summary">
          {stockParse.stock.length} sheet {stockParse.stock.length === 1 ? 'size' : 'sizes'}, {sheetSummary}
        </div>
      )}
    </div>
  )
}
