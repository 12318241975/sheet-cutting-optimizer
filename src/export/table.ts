/**
 * Table layout for export pages: sections (legend, cut list, offcuts…) flow
 * through a list of column boxes, continuing onto further pages when they run
 * out. A section that breaks repeats its title ("… continued") and header row.
 * Pure: returns SVG fragments.
 */
import { line, midBaseline, text, wrapText, type Box } from './svg'

export interface Column {
  title: string
  /** Share of the table width (weights are normalised). */
  weight: number
  align?: 'start' | 'middle' | 'end'
}

export interface Row {
  cells: string[]
  /** One text across the whole width instead of cells (e.g. the trim note). */
  note?: string
  bold?: boolean
  /** Extra attributes on the row's <g> (class, data-*), for tests and tools. */
  attrs?: string
}

export interface Section {
  title: string
  columns: Column[]
  rows: Row[]
  /** Shown as a note when there are no rows. */
  emptyText?: string
}

export interface TableStyle {
  size: number
  lineH: number
  pad: number
  titleSize: number
  gap: number
}

export const TABLE_STYLE: TableStyle = { size: 2.4, lineH: 3.0, pad: 1.0, titleSize: 3, gap: 4 }

interface Cursor {
  page: number
  box: number
  y: number
}

/**
 * Lay out sections into boxes. `boxesForPage(i)` gives the column boxes of
 * page i (page 0 is the drawing page; later pages are continuation pages).
 * Returns one SVG fragment per page used (at least one).
 */
export function flowTables(
  sections: Section[],
  boxesForPage: (page: number) => Box[],
  style: TableStyle = TABLE_STYLE,
): string[] {
  const pages: string[][] = [[]]
  let boxes = boxesForPage(0)
  const cur: Cursor = { page: 0, box: 0, y: boxes[0]?.y ?? 0 }
  const box = () => boxes[cur.box]
  const out = (s: string) => pages[cur.page].push(s)
  const advance = () => {
    cur.box++
    if (cur.box >= boxes.length) {
      cur.page++
      pages.push([])
      boxes = boxesForPage(cur.page)
      cur.box = 0
    }
    cur.y = box().y
  }
  const room = () => box().y + box().h - cur.y
  const headerH = style.lineH + style.pad
  const titleH = style.titleSize + 1.5

  const colX = (cols: Column[], b: Box) => {
    const total = cols.reduce((s, c) => s + c.weight, 0)
    const xs: { x: number; w: number }[] = []
    let x = b.x
    for (const c of cols) {
      const w = (b.w * c.weight) / total
      xs.push({ x, w })
      x += w
    }
    return xs
  }

  const rowLines = (r: Row, cols: Column[], b: Box): string[][] => {
    if (r.note !== undefined) return [wrapText(r.note, b.w - 1, style.size)]
    const xs = colX(cols, b)
    return r.cells.map((c, i) => wrapText(c, (xs[i]?.w ?? b.w) - 1.2, style.size))
  }

  const drawTitle = (s: Section, cont: boolean) => {
    out(
      text(box().x, cur.y + style.titleSize, cont ? `${s.title} (continued)` : s.title, {
        size: style.titleSize,
        weight: 'bold',
      }),
    )
    cur.y += titleH
  }

  const drawHeader = (s: Section) => {
    const b = box()
    const xs = colX(s.columns, b)
    s.columns.forEach((c, i) => out(cellText(c.title, xs[i], c.align, cur.y, true)))
    cur.y += headerH
    out(line(b.x, cur.y - style.pad / 2, b.x + b.w, cur.y - style.pad / 2, 0.25))
  }

  const cellText = (
    s: string,
    col: { x: number; w: number },
    align: Column['align'],
    top: number,
    bold = false,
  ) => {
    const y = midBaseline(top + style.lineH / 2, style.size)
    const x = align === 'end' ? col.x + col.w - 0.6 : align === 'middle' ? col.x + col.w / 2 : col.x + 0.6
    return text(x, y, s, { size: style.size, anchor: align ?? 'start', weight: bold ? 'bold' : 'normal' })
  }

  const drawRow = (r: Row, s: Section, lines: string[][]) => {
    const b = box()
    const h = Math.max(1, ...lines.map((l) => l.length)) * style.lineH + style.pad
    const parts: string[] = []
    if (r.note !== undefined) {
      lines[0].forEach((l, k) =>
        parts.push(
          text(b.x + 0.6, midBaseline(cur.y + style.lineH * (k + 0.5), style.size), l, {
            size: style.size,
            weight: r.bold ? 'bold' : 'normal',
          }),
        ),
      )
    } else {
      const xs = colX(s.columns, b)
      lines.forEach((cell, i) =>
        cell.forEach((l, k) =>
          parts.push(cellText(l, xs[i], s.columns[i]?.align, cur.y + style.lineH * k, r.bold)),
        ),
      )
    }
    parts.push(
      line(
        b.x,
        cur.y + h - style.pad / 2,
        b.x + b.w,
        cur.y + h - style.pad / 2,
        0.1,
        'stroke-opacity="0.35"',
      ),
    )
    out(r.attrs ? `<g ${r.attrs}>${parts.join('')}</g>` : parts.join(''))
    cur.y += h
  }

  let first = true
  for (const s of sections) {
    if (!first) cur.y += style.gap
    first = false
    const rows: Row[] = s.rows.length > 0 ? s.rows : [{ cells: [], note: s.emptyText ?? 'None' }]
    const hasHeader = s.rows.length > 0
    // Start the section where its title, header and first row fit.
    const firstH = () =>
      titleH + (hasHeader ? headerH : 0) + rowHeight(rowLines(rows[0], s.columns, box()), style)
    if (room() < firstH() && cur.y > box().y) advance()
    drawTitle(s, false)
    if (hasHeader) drawHeader(s)
    let inBox = 0
    for (const r of rows) {
      let lines = rowLines(r, s.columns, box())
      if (room() < rowHeight(lines, style) && inBox > 0) {
        advance()
        drawTitle(s, true)
        if (hasHeader) drawHeader(s)
        inBox = 0
        lines = rowLines(r, s.columns, box())
      }
      drawRow(r, s, lines)
      inBox++
    }
  }
  return pages.map((p) => p.join(''))
}

function rowHeight(lines: string[][], style: TableStyle): number {
  return Math.max(1, ...lines.map((l) => l.length)) * style.lineH + style.pad
}

/** Total height of the sections laid out in one box of width `w` (no breaks). */
export function tablesHeight(sections: Section[], w: number, style: TableStyle = TABLE_STYLE): number {
  const b: Box = { x: 0, y: 0, w, h: 1e9 }
  let h = 0
  sections.forEach((s, i) => {
    if (i > 0) h += style.gap
    h += style.titleSize + 1.5
    if (s.rows.length > 0) h += style.lineH + style.pad
    const total = s.columns.reduce((a, c) => a + c.weight, 0)
    const rows = s.rows.length > 0 ? s.rows : [{ cells: [], note: s.emptyText ?? 'None' }]
    for (const r of rows) {
      const lines =
        r.note !== undefined
          ? [wrapText(r.note, b.w - 1, style.size)]
          : r.cells.map((c, k) =>
              wrapText(c, (b.w * (s.columns[k]?.weight ?? total)) / total - 1.2, style.size),
            )
      h += rowHeight(lines, style)
    }
  })
  return h
}
