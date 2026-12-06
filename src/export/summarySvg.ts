/**
 * One-page job summary: piece totals, sheets used, utilization, total cuts,
 * unplaced pieces and (if a thickness is set) volume. Pure: returns an SVG
 * string (1 user unit = 1 mm). Long lists shrink their text, then truncate.
 */
import { pieceStyles } from '../pieceStyle'
import { layoutStats } from '../solver/stats'
import type { Layout, Piece, Settings, SheetStock } from '../types'
import { UNITS_PER_MM } from '../types'
import { formatMm } from '../units'
import { esc, line, MARGIN, paperMm, svgDocument, text } from './svg'
import { flowTables, tablesHeight, TABLE_STYLE, type Row, type Section, type TableStyle } from './table'

export interface SummaryContext {
  pieces: Piece[]
  settings: Settings
  projectName: string
  date: string
  /** Stock lines, to name sheet sizes; optional. */
  stock?: SheetStock[]
  /** Default A4 portrait. */
  pageMm?: { w: number; h: number }
}

const size = (w: number, h: number) => `${formatMm(w)} × ${formatMm(h)}`
const pct = (v: number) => `${(v * 100).toFixed(1)} %`

/** Volume in m³ of an area in units² at a thickness in units. */
function m3(areaUnits2: number, thickness: number): string {
  const mm3 = (areaUnits2 / (UNITS_PER_MM * UNITS_PER_MM)) * (thickness / UNITS_PER_MM)
  return `${(mm3 / 1e9).toFixed(4)} m³`
}

export function summarySections(layout: Layout, ctx: SummaryContext): Section[] {
  const stats = layoutStats(layout, ctx.settings)
  const styles = pieceStyles(ctx.pieces)
  const placed = new Map<string, number>()
  for (const s of layout.sheets)
    for (const p of s.placements) placed.set(p.pieceId, (placed.get(p.pieceId) ?? 0) + 1)
  const unplaced = new Map<string, number>()
  for (const u of layout.unplaced) unplaced.set(u.pieceId, (unplaced.get(u.pieceId) ?? 0) + 1)

  const totalQty = ctx.pieces.reduce((a, p) => a + p.quantity, 0)
  const overview: Row[] = [
    ['Pieces placed', `${stats.placedCount} of ${totalQty}`],
    ['Sheets used', String(stats.sheetsUsed)],
    ['Overall utilization', pct(stats.utilization)],
    ['Total cuts', String(stats.cutCount)],
    ['Kerf / edge trim', `${formatMm(ctx.settings.kerf)} mm / ${formatMm(ctx.settings.edgeTrim)} mm`],
    ['Unplaced pieces', String(stats.unplacedCount)],
    ...(ctx.settings.thickness !== null && ctx.settings.thickness > 0
      ? [
          ['Sheet thickness', `${formatMm(ctx.settings.thickness)} mm`],
          ['Volume of sheets used', m3(stats.sheetArea, ctx.settings.thickness)],
          ['Volume of placed pieces', m3(stats.placedArea, ctx.settings.thickness)],
        ]
      : []),
  ].map(([k, v]) => ({ cells: [k, v], attrs: `class="overview-row" data-key="${esc(k)}"` }))

  const pieceRows: Row[] = ctx.pieces.map((p) => {
    const pl = placed.get(p.id) ?? 0
    const un = unplaced.get(p.id) ?? Math.max(0, p.quantity - pl)
    return {
      cells: [
        styles.get(p.id)?.letter ?? '?',
        size(p.w, p.h),
        String(p.quantity),
        p.label ?? '',
        String(pl),
        String(un),
      ],
      bold: un > 0,
      attrs: `class="piece-row" data-piece="${esc(p.id)}"`,
    }
  })

  // Sheets used per stock size.
  const byStock = new Map<string, { w: number; h: number; count: number; area: number; placed: number }>()
  layout.sheets.forEach((s) => {
    const key = `${s.stockId}|${s.w}x${s.h}`
    const e = byStock.get(key) ?? { w: s.w, h: s.h, count: 0, area: 0, placed: 0 }
    e.count++
    e.area += s.w * s.h
    e.placed += s.placements.reduce((a, p) => a + p.w * p.h, 0)
    byStock.set(key, e)
  })
  const stockRows: Row[] = [...byStock.values()].map((e) => ({
    cells: [size(e.w, e.h), String(e.count), pct(e.area > 0 ? e.placed / e.area : 0)],
    attrs: 'class="stock-row"',
  }))

  const sheetRows: Row[] = layout.sheets.map((s, i) => {
    const st = stats.sheets[i]
    return {
      cells: [
        String(i + 1),
        size(s.w, s.h),
        String(s.placements.length),
        pct(st.utilization),
        String(st.cutCount),
        String(st.leftovers.filter((l) => !l.scrap).length),
      ],
      attrs: 'class="sheet-row"',
    }
  })

  const unplacedRows: Row[] = ctx.pieces
    .filter((p) => (unplaced.get(p.id) ?? 0) > 0)
    .map((p) => ({
      cells: [styles.get(p.id)?.letter ?? '?', size(p.w, p.h), String(unplaced.get(p.id)), p.label ?? ''],
      attrs: 'class="unplaced-row"',
    }))

  return [
    {
      title: 'Overview',
      columns: [
        { title: 'Item', weight: 40 },
        { title: 'Value', weight: 60 },
      ],
      rows: overview,
    },
    {
      title: 'Pieces',
      columns: [
        { title: 'Letter', weight: 10 },
        { title: 'Size (mm)', weight: 22 },
        { title: 'Qty', weight: 9, align: 'end' },
        { title: 'Label', weight: 33 },
        { title: 'Placed', weight: 12, align: 'end' },
        { title: 'Unplaced', weight: 14, align: 'end' },
      ],
      rows: pieceRows,
      emptyText: 'No pieces.',
    },
    {
      title: 'Sheets used by size',
      columns: [
        { title: 'Sheet size (mm)', weight: 40 },
        { title: 'Count', weight: 20, align: 'end' },
        { title: 'Utilization', weight: 25, align: 'end' },
      ],
      rows: stockRows,
      emptyText: 'No sheets used.',
    },
    {
      title: 'Sheets',
      columns: [
        { title: 'Sheet', weight: 10, align: 'end' },
        { title: 'Size (mm)', weight: 25 },
        { title: 'Pieces', weight: 12, align: 'end' },
        { title: 'Utilization', weight: 17, align: 'end' },
        { title: 'Cuts', weight: 10, align: 'end' },
        { title: 'Usable offcuts', weight: 20, align: 'end' },
      ],
      rows: sheetRows,
      emptyText: 'No sheets used.',
    },
    {
      title: 'Unplaced pieces',
      columns: [
        { title: 'Letter', weight: 10 },
        { title: 'Size (mm)', weight: 22 },
        { title: 'Qty', weight: 9, align: 'end' },
        { title: 'Label', weight: 59 },
      ],
      rows: unplacedRows,
      emptyText: 'None: every piece is placed.',
    },
  ]
}

/** Shrink the table text until everything fits; truncate long lists as a last resort. */
function fitStyle(secs: Section[], w: number, h: number): { secs: Section[]; style: TableStyle } {
  for (const f of [1, 0.9, 0.8, 0.72]) {
    const style: TableStyle = {
      size: TABLE_STYLE.size * f,
      lineH: TABLE_STYLE.lineH * f,
      pad: TABLE_STYLE.pad * f,
      titleSize: TABLE_STYLE.titleSize * f,
      gap: TABLE_STYLE.gap * f,
    }
    if (tablesHeight(secs, w, style) <= h) return { secs, style }
  }
  const style: TableStyle = { size: 1.75, lineH: 2.2, pad: 0.6, titleSize: 2.2, gap: 2.5 }
  // Truncate the longest section until it fits.
  const out = secs.map((s) => ({ ...s, rows: [...s.rows] }))
  const removed = new Map<Section, number>()
  for (let guard = 0; guard < 10000 && tablesHeight(out, w, style) > h; guard++) {
    const longest = out.reduce((a, b) => (b.rows.length > a.rows.length ? b : a))
    if (longest.rows.length <= 2) break
    const r = removed.get(longest) ?? 0
    if (r > 0) longest.rows.pop() // the previous "… more" note
    longest.rows.pop()
    removed.set(longest, r + 1)
    longest.rows.push({ cells: [], note: `… and ${r + 1} more (see the cutting sheets).` })
  }
  return { secs: out, style }
}

/** The summary page as an SVG string. */
export function summarySvg(layout: Layout, ctx: SummaryContext): string {
  const page = ctx.pageMm ?? paperMm('A4', 'portrait')
  const top = MARGIN + 18
  const box = { x: MARGIN, y: top, w: page.w - 2 * MARGIN, h: page.h - top - MARGIN }
  const { secs, style } = fitStyle(summarySections(layout, ctx), box.w, box.h)
  const body = flowTables(secs, () => [box], style)[0]
  const name = ctx.projectName.trim() || 'Untitled project'
  const head =
    text(MARGIN, MARGIN + 5, name, { size: 5, weight: 'bold', attrs: 'class="hdr-name"' }) +
    text(page.w - MARGIN, MARGIN + 5, 'Job summary', { size: 4, anchor: 'end', weight: 'bold' }) +
    text(
      MARGIN,
      MARGIN + 11.5,
      `${ctx.date}   ·   Units: mm   ·   ${layout.sheets.length} sheet${layout.sheets.length === 1 ? '' : 's'}   ·   ` +
        `Algorithm: ${layout.algorithm}, sort ${layout.sort}`,
      { size: 3, attrs: 'class="hdr-info"' },
    ) +
    line(MARGIN, MARGIN + 15, page.w - MARGIN, MARGIN + 15, 0.3)
  return svgDocument(page, `<g class="summary">${head}<g class="tables">${body}</g></g>`)
}
