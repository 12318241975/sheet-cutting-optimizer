/**
 * Small SVG string helpers for the export pages. Pure: no DOM.
 *
 * Every export page uses 1 SVG user unit = 1 mm on paper. Only presentation
 * attributes are used (no CSS), because svg2pdf.js and the canvas renderer
 * both read those reliably. Text uses Helvetica, which jsPDF has built in.
 */

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Paper sizes in mm (portrait). */
export const PAPER = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
} as const

export type PaperSize = keyof typeof PAPER
export type Orientation = 'portrait' | 'landscape'

export function paperMm(paper: PaperSize, orientation: Orientation): { w: number; h: number } {
  const p = PAPER[paper]
  return orientation === 'portrait' ? { w: p.w, h: p.h } : { w: p.h, h: p.w }
}

/** Page margin, mm. */
export const MARGIN = 10

export const FONT = 'Helvetica, Arial, sans-serif'

/** Escape text for SVG content and attribute values. */
export function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** A coordinate with at most 3 decimals ("12.5", not "12.500000001"). */
export function n(v: number): string {
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

/** Rough Helvetica text width in mm (average glyph ≈ 0.56 em). */
export function textWidth(s: string, size: number): number {
  return s.length * size * 0.56
}

export interface TextOpts {
  size?: number
  anchor?: 'start' | 'middle' | 'end'
  weight?: 'normal' | 'bold'
  fill?: string
  rotate?: number
  attrs?: string
}

/** A text element. `y` is the baseline. */
export function text(x: number, y: number, s: string, o: TextOpts = {}): string {
  const size = o.size ?? 2.5
  const parts = [
    `x="${n(x)}"`,
    `y="${n(y)}"`,
    `font-family="${FONT}"`,
    `font-size="${n(size)}"`,
    `fill="${o.fill ?? '#000'}"`,
  ]
  if (o.anchor && o.anchor !== 'start') parts.push(`text-anchor="${o.anchor}"`)
  if (o.weight === 'bold') parts.push('font-weight="bold"')
  if (o.rotate) parts.push(`transform="rotate(${n(o.rotate)} ${n(x)} ${n(y)})"`)
  if (o.attrs) parts.push(o.attrs)
  return `<text ${parts.join(' ')}>${esc(s)}</text>`
}

/** Baseline y that centres text of `size` vertically on `cy`. */
export function midBaseline(cy: number, size: number): number {
  return cy + size * 0.35
}

export function line(x1: number, y1: number, x2: number, y2: number, width: number, extra = ''): string {
  return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="#000" stroke-width="${n(width)}"${extra ? ' ' + extra : ''}/>`
}

export function rect(b: Box, attrs: string): string {
  return `<rect x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}" ${attrs}/>`
}

/** Filled arrowhead with its tip at (x, y), pointing in direction (dx, dy). */
export function arrow(x: number, y: number, dx: number, dy: number, len = 1.8, half = 0.5): string {
  const bx = x - dx * len
  const by = y - dy * len
  const px = -dy * half
  const py = dx * half
  return `<path d="M${n(x)},${n(y)} L${n(bx + px)},${n(by + py)} L${n(bx - px)},${n(by - py)} Z" fill="#000"/>`
}

/** Mix a #rrggbb colour with white. `t` = share of white, 0–1. */
export function lighten(hex: string, t: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return '#ffffff'
  const v = parseInt(m[1], 16)
  const ch = (shift: number) => {
    const c = (v >> shift) & 255
    return Math.round(c + (255 - c) * t)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(16)}${ch(8)}${ch(0)}`
}

/** Wrap a document body into a page-sized SVG (1 user unit = 1 mm). */
export function svgDocument(page: { w: number; h: number }, body: string, defs = ''): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${n(page.w)}mm" height="${n(page.h)}mm" ` +
    `viewBox="0 0 ${n(page.w)} ${n(page.h)}">` +
    (defs ? `<defs>${defs}</defs>` : '') +
    `<rect x="0" y="0" width="${n(page.w)}" height="${n(page.h)}" fill="#fff"/>` +
    body +
    `</svg>`
  )
}

/**
 * Greedy word wrap by estimated width. Breaks after ", " first, then spaces;
 * a single over-long word is kept whole.
 */
export function wrapText(s: string, width: number, size: number): string[] {
  if (textWidth(s, size) <= width) return [s]
  const maxChars = Math.max(4, Math.floor(width / (size * 0.56)))
  const tokens = s.split(/(?<=, )|(?<= )/)
  const lines: string[] = []
  let cur = ''
  for (const t of tokens) {
    if (cur && (cur + t).trimEnd().length > maxChars) {
      lines.push(cur.trimEnd())
      cur = t
    } else cur += t
  }
  if (cur.trim()) lines.push(cur.trimEnd())
  return lines
}

/** Today's date as YYYY-MM-DD (local time). */
export function today(): string {
  const d = new Date()
  const p = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
