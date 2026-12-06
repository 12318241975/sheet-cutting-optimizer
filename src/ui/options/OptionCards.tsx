/**
 * Solver options side by side: a thumbnail of every sheet, the key numbers,
 * which algorithm and sort produced the option, standout labels, and every
 * score term's raw value and weighted contribution.
 *
 * Keyboard: the cards form a radio group with a roving tab index; arrow keys,
 * Home and End move the selection.
 */
import { useMemo, useRef, type KeyboardEvent } from 'react'
import { pieceStyles, type PieceStyle } from '../../pieceStyle'
import type { PortfolioOption } from '../../solver/portfolio'
import type { Piece, Settings, Sheet } from '../../types'
import { formatMm } from '../../units'
import { ALGORITHM_NAMES, SORT_NAMES } from './names'
import './options.css'

export interface OptionCardsProps {
  options: PortfolioOption[]
  selectedIndex: number
  onSelect(index: number): void
  pieces: Piece[]
  settings: Settings
}

const MAX_THUMBS = 6
const pct = (x: number) => `${(x * 100).toFixed(1)}%`
const signed = (x: number) => (x < 0 ? `−${(-x).toFixed(4)}` : `+${x.toFixed(4)}`)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function OptionCards({ options, selectedIndex, onSelect, pieces, settings }: OptionCardsProps) {
  const styles = useMemo(() => pieceStyles(pieces), [pieces])
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  if (options.length === 0) return null

  const move = (to: number) => {
    const i = (to + options.length) % options.length
    onSelect(i)
    refs.current[i]?.focus()
  }
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const keys: Record<string, number> = {
      ArrowRight: i + 1,
      ArrowDown: i + 1,
      ArrowLeft: i - 1,
      ArrowUp: i - 1,
      Home: 0,
      End: options.length - 1,
    }
    if (e.key in keys) {
      e.preventDefault()
      move(keys[e.key])
    }
  }

  return (
    <div className="option-cards" role="radiogroup" aria-label="Solver options">
      {options.map((o, i) => {
        const selected = i === selectedIndex
        const s = o.layout.score
        const partial = (s?.stopCuts ?? 0) + (s?.plungeCuts ?? 0)
        return (
          <div key={i} className={`option-card${selected ? ' selected' : ''}`}>
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              className="option-main"
              ref={(el) => {
                refs.current[i] = el
              }}
              onClick={() => onSelect(i)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <span className="option-title">Option {i + 1}</span>
              {o.labels.length > 0 && (
                <span className="option-badges">
                  {o.labels.map((l) => (
                    <span key={l} className={`option-badge${l === 'Best score' ? ' primary' : ''}`}>
                      {l}
                    </span>
                  ))}
                </span>
              )}
              <span className="option-thumbs">
                {o.layout.sheets.slice(0, MAX_THUMBS).map((sh, k) => (
                  <SheetThumb key={sh.id} sheet={sh} styles={styles} title={`Sheet ${k + 1}`} />
                ))}
                {o.layout.sheets.length > MAX_THUMBS && (
                  <span className="option-more">+{o.layout.sheets.length - MAX_THUMBS}</span>
                )}
              </span>
              <span className="option-util">{pct(o.stats.utilization)}</span>
              <span className="option-facts">
                {plural(o.stats.sheetsUsed, 'sheet')} · {plural(o.stats.cutCount, 'cut')}
                {partial > 0 && ` · Partial cuts: ${partial}`}
                {o.stats.unplacedCount > 0 && (
                  <span className="option-unplaced"> · {o.stats.unplacedCount} unplaced</span>
                )}
              </span>
              <span className="option-source">
                {ALGORITHM_NAMES[o.layout.algorithm]}, {SORT_NAMES[o.layout.sort]} sort
                {!o.layout.rotation && ', no rotation'}
                {o.layout.blockGrouping && ', blocks'}
                {o.improved && ', improved'}
              </span>
            </button>
            {s && (
              <details className="option-score">
                <summary>
                  Score <strong>{s.total.toFixed(4)}</strong>
                </summary>
                <ScoreTable option={o} settings={settings} />
              </details>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ScoreTable({ option, settings }: { option: PortfolioOption; settings: Settings }) {
  const s = option.layout.score!
  const c = option.contributions
  const perPiece = option.stats.placedCount > 0 ? s.cutCount / option.stats.placedCount : 0
  const rows: [string, string, number, string][] = [
    ['Utilization', pct(s.utilization), c.utilization, 'Placed area ÷ sheet area'],
    ['Sheets used', String(s.sheetsUsed), c.sheetsUsed, 'Fewer is better'],
    ['Cuts', `${s.cutCount} (${perPiece.toFixed(2)}/piece)`, c.cutCount, 'Fewer cuts per piece is better'],
    ['Grouping', pct(s.grouping), c.grouping, 'Pieces next to an identical piece'],
    ['Offcut quality', pct(s.offcutQuality), c.offcutQuality, 'Largest leftover ÷ all leftover'],
    ['Offcut position', pct(s.offcutPosition), c.offcutPosition, 'Leftover not touching a sheet edge'],
  ]
  if (s.stopCuts > 0 || settings.partialCuts !== 'off')
    rows.push(['Stop cuts', String(s.stopCuts), c.stopCuts, 'Partial cuts that stop part-way'])
  if (s.plungeCuts > 0 || settings.partialCuts === 'any')
    rows.push(['Plunge cuts', String(s.plungeCuts), c.plungeCuts, 'Interior cuts'])
  if (option.stats.unplacedCount > 0)
    rows.push(['Unplaced', String(option.stats.unplacedCount), c.unplaced, 'Pieces that did not fit'])
  return (
    <table className="score-table">
      <thead>
        <tr>
          <th scope="col">Term</th>
          <th scope="col">Value</th>
          <th scope="col">Points</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([term, raw, pts, hint]) => (
          <tr key={term} title={hint}>
            <th scope="row">{term}</th>
            <td>{raw}</td>
            <td>{signed(pts)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td />
          <td>{s.total.toFixed(4)}</td>
        </tr>
      </tfoot>
    </table>
  )
}

/** A light thumbnail: sheet outline and coloured piece rects, no text. */
function SheetThumb({
  sheet,
  styles,
  title,
}: {
  sheet: Sheet
  styles: Map<string, PieceStyle>
  title: string
}) {
  const maxW = 72
  const maxH = 110
  const scale = Math.min(maxW / sheet.w, maxH / sheet.h)
  return (
    <svg
      className="option-thumb"
      viewBox={`0 0 ${sheet.w} ${sheet.h}`}
      width={Math.max(8, Math.round(sheet.w * scale))}
      height={Math.max(8, Math.round(sheet.h * scale))}
      role="img"
      aria-label={`${title}: ${formatMm(sheet.w)} × ${formatMm(sheet.h)} mm, ${plural(sheet.placements.length, 'piece')}`}
    >
      <rect className="thumb-bg" x={0} y={0} width={sheet.w} height={sheet.h} />
      {sheet.placements.map((p) => (
        <rect
          key={p.uid}
          className="thumb-piece"
          x={p.x}
          y={p.y}
          width={p.w}
          height={p.h}
          fill={styles.get(p.pieceId)?.color ?? '#5a6572'}
        />
      ))}
      <rect className="thumb-outline" x={0} y={0} width={sheet.w} height={sheet.h} />
    </svg>
  )
}
