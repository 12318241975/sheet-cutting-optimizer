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
  /** Unused since sizes moved to the hover title; kept so callers needn't change. */
  base?: number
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
        <rect width={base * 0.6} height={base * 0.6} fill="#2a3542" />
        <line x1="0" y1="0" x2="0" y2={base * 0.6} stroke="#5a6b80" strokeWidth={base * 0.08} />
      </pattern>
      <pattern
        id={scrapId}
        patternUnits="userSpaceOnUse"
        width={base * 0.4}
        height={base * 0.4}
        patternTransform="rotate(45)"
      >
        <rect width={base * 0.4} height={base * 0.4} fill="#14181e" />
        <line x1="0" y1="0" x2="0" y2={base * 0.4} stroke="#2f3843" strokeWidth={base * 0.1} />
      </pattern>
    </defs>
  )
}

/** Hatched leftover panels (scrap darker); the size shows on hover. */
export function LeftoverLayer({
  leftovers,
  hatchId,
  scrapId,
}: {
  leftovers: readonly LeftoverRect[]
  hatchId: string
  scrapId: string
  /** Unused since sizes moved to the hover title; kept so callers needn't change. */
  base?: number
}) {
  return (
    <>
      {leftovers
        .filter((r) => r.w > 0 && r.h > 0)
        .map((r, i) => (
            <g key={`l${i}`} className={r.scrap ? 'leftover scrap' : 'leftover'}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={`url(#${r.scrap ? scrapId : hatchId})`} />
              <title>
                {r.scrap ? 'Scrap' : 'Offcut'} {formatMm(r.w)} × {formatMm(r.h)} mm
              </title>
            </g>
        ))}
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
