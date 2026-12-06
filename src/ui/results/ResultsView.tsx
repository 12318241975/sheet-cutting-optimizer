/**
 * Shows a solved layout read-only: summary stats, every sheet drawn to scale,
 * usable offcuts per sheet, and the Unplaced list.
 */
import { useMemo, useState } from 'react'
import { pieceStyles } from '../../pieceStyle'
import { layoutStats } from '../../solver/stats'
import type { Layout, Piece, Settings, SheetStock } from '../../types'
import { formatMm } from '../../units'
import { SheetView } from '../editor/SheetView'
import './results.css'

export interface ResultsViewProps {
  layout: Layout
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`

export function ResultsView({ layout, pieces, settings }: ResultsViewProps) {
  const [hover, setHover] = useState<string | null>(null)
  const pieceById = useMemo(() => new Map(pieces.map((p) => [p.id, p])), [pieces])
  const styles = useMemo(() => pieceStyles(pieces), [pieces])
  const stats = useMemo(() => layoutStats(layout, settings), [layout, settings])

  const unplacedByPiece = new Map<string, number>()
  for (const u of layout.unplaced) unplacedByPiece.set(u.pieceId, (unplacedByPiece.get(u.pieceId) ?? 0) + 1)

  return (
    <section className="results" aria-label="Result">
      <dl className="results-stats">
        <div>
          <dt>Utilization</dt>
          <dd>{pct(stats.utilization)}</dd>
        </div>
        <div>
          <dt>Sheets used</dt>
          <dd>{stats.sheetsUsed}</dd>
        </div>
        <div>
          <dt>Cuts</dt>
          <dd>{stats.cutCount}</dd>
        </div>
        <div>
          <dt>Pieces placed</dt>
          <dd>
            {stats.placedCount} / {stats.placedCount + stats.unplacedCount}
          </dd>
        </div>
        <div>
          <dt>Algorithm</dt>
          <dd>
            {layout.algorithm}, {layout.sort} sort
          </dd>
        </div>
      </dl>

      {layout.unplaced.length > 0 && (
        <div className="unplaced" role="status">
          <h3>Unplaced ({layout.unplaced.length})</h3>
          <ul>
            {[...unplacedByPiece].map(([id, n]) => {
              const p = pieceById.get(id)
              return (
                <li key={id}>
                  <span className="swatch" style={{ background: styles.get(id)?.color }} />
                  {styles.get(id)?.letter} {p && `${formatMm(p.w)} × ${formatMm(p.h)}`}
                  {p?.label && ` ${p.label}`} × {n}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="sheet-list">
        {layout.sheets.map((sheet, i) => {
          const s = stats.sheets[i]
          const offcuts = s.leftovers.filter((o) => !o.scrap).sort((a, b) => b.w * b.h - a.w * a.h)
          return (
            <figure key={sheet.id} className="sheet-card">
              <figcaption>
                <strong>
                  Sheet {i + 1} of {layout.sheets.length}
                </strong>{' '}
                · {formatMm(sheet.w)} × {formatMm(sheet.h)} · {pct(s.utilization)} · {s.cutCount} cuts
              </figcaption>
              <SheetView
                sheet={sheet}
                pieces={pieceById}
                styles={styles}
                leftovers={s.leftovers}
                edgeTrim={settings.edgeTrim}
                highlightPieceId={hover}
                onHoverPiece={setHover}
                width={sheet.w >= sheet.h ? 560 : 300}
                title={`Sheet ${i + 1}`}
              />
              {offcuts.length > 0 && (
                <p className="offcuts">
                  Offcuts: {offcuts.map((o) => `${formatMm(o.w)} × ${formatMm(o.h)}`).join(', ')}
                </p>
              )}
            </figure>
          )
        })}
      </div>
    </section>
  )
}
