/** SVG building blocks shared by the read-only sheet view and the editor. */
import type { Rect } from '../../types'
import { formatMm } from '../../units'

export interface LeftoverRect extends Rect {
  scrap: boolean
}

/** Hatch patterns for leftovers (light) and scrap (dark). */
export function SheetPatterns({
  hatchId,
  scrapId,
  base,
}: {
  hatchId: string
  scrapId: string
  base: number
}) {
  return (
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
  )
}

/** Hatched leftover panels with their dimensions; scrap darker and unlabelled. */
export function LeftoverLayer({
  leftovers,
  hatchId,
  scrapId,
  base,
}: {
  leftovers: readonly LeftoverRect[]
  hatchId: string
  scrapId: string
  base: number
}) {
  return (
    <>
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
    </>
  )
}

/** Dashed outline of the usable area when there is an edge trim. */
export function TrimOutline({ sheet, edgeTrim }: { sheet: { w: number; h: number }; edgeTrim: number }) {
  if (edgeTrim <= 0) return null
  return (
    <rect
      className="sheet-trim"
      x={edgeTrim}
      y={edgeTrim}
      width={sheet.w - 2 * edgeTrim}
      height={sheet.h - 2 * edgeTrim}
    />
  )
}
