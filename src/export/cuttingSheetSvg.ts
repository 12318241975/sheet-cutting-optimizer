/**
 * Shop-floor cutting sheet: one physical sheet drawn to a standard scale on a
 * paper page, with dimensions, numbered cuts, a piece legend, the cut list and
 * usable offcuts. Pure: returns SVG strings (1 user unit = 1 mm on paper), so
 * it runs in Node and in tests. The PDF and PNG exporters render these.
 *
 * Partial cuts (later step): `segmentsForSheet` is the one place that derives
 * cut segments for a sheet without a cut tree. Drawing (`drawCut`) and the
 * table (`cutSection`) already switch on `CutSegment.type`: 'stop' is dashed
 * with a perpendicular tick where it stops, 'plunge' is dotted, and a Type /
 * Start / Stop column appears whenever a segment is not 'full'.
 */
import { buildCutList, cutListRows, isScrap, leftovers, usableOffcuts, usableRect } from '../cutTree'
import { pieceStyles, type PieceStyle } from '../pieceStyle'
import type { CutNode, CutSegment, Len, Piece, Settings, Sheet } from '../types'
import { UNITS_PER_MM } from '../types'
import { formatMm } from '../units'
import {
  arrow,
  esc,
  lighten,
  line,
  MARGIN,
  midBaseline,
  n,
  paperMm,
  rect,
  svgDocument,
  text,
  textWidth,
  type Box,
  type PaperSize,
} from './svg'
import { flowTables, tablesHeight, type Row, type Section } from './table'

export interface CuttingSheetContext {
  pieces: Piece[]
  settings: Settings
  projectName: string
  /** Shown in the header as given, e.g. "2026-12-05". */
  date: string
  /** 0-based index of this sheet in the layout. */
  sheetIndex: number
  sheetCount: number
  /** Paper size in mm. See `choosePageMm`. */
  pageMm: { w: number; h: number }
}

/** Standard drawing scales (1:n), largest drawing first. 1:100 is a last resort. */
export const SCALES = [5, 10, 20, 25, 50, 100] as const

const HEADER_H = 18
const FOOTER_H = 8
/** Room above / left of the sheet for ordinate labels and the overall dimension. */
const DIM_TOP = 17
const DIM_LEFT = 17
const DIM_PAD = 2
const TABLE_MIN_W = 100
const TABLE_MIN_H = 45
const GAP = 6

const mm = (len: Len) => formatMm(len)
const size = (w: Len, h: Len) => `${mm(w)} × ${mm(h)}`

// ---------------------------------------------------------------------------
// Cuts

/**
 * Cut segments of a sheet in cutting order. With a cut tree: its full cuts.
 * EXTENSION POINT (partial cuts): without a tree, call the segment builder
 * from cutTree here once it exists; everything downstream already handles
 * 'stop' / 'plunge' segments.
 */
export function segmentsForSheet(sheet: Sheet): CutSegment[] {
  return sheet.cutTree ? buildCutList(sheet.cutTree) : []
}

/** One cut as shown on the cutting sheet. */
export interface SheetCut {
  segment: CutSegment
  /** From the uncut sheet's left ('v') or top ('h') edge to the cut line, trim included. */
  distanceFromEdge: Len
  /** From the leading edge of the panel being cut (the fence setting). null when unknown. */
  fromPanelEdge: Len | null
  length: Len
  /** What the cut releases: "A 600 × 400", "strip 1220 × 400", "offcut …". */
  results: string[]
}

type SplitNode = Extract<CutNode, { kind: 'split' }>

const hasPiece = (c: CutNode): boolean =>
  c.kind === 'leaf' ? c.placementUid !== undefined : hasPiece(c.children[0]) || hasPiece(c.children[1])

/** Cut list of a sheet with panel-relative fences and released panels. */
export function sheetCuts(sheet: Sheet, pieces: Piece[], settings: Settings): SheetCut[] {
  const styles = pieceStyles(pieces)
  if (!sheet.cutTree) {
    return segmentsForSheet(sheet).map((segment) => ({
      segment,
      distanceFromEdge: segment.dir === 'v' ? segment.x1 : segment.y1,
      fromPanelEdge: null,
      length: Math.abs(segment.x2 - segment.x1) + Math.abs(segment.y2 - segment.y1),
      results: [],
    }))
  }
  // Split nodes by cut geometry, in pre-order, to find each row's panel.
  const byKey = new Map<string, SplitNode[]>()
  const key = (dir: string, at: number, a: number, b: number) => `${dir}:${at}:${a}:${b}`
  const walk = (c: CutNode) => {
    if (c.kind === 'leaf') return
    const k = c.dir === 'v' ? key('v', c.at, c.y, c.y + c.h) : key('h', c.at, c.x, c.x + c.w)
    byKey.set(k, [...(byKey.get(k) ?? []), c])
    walk(c.children[0])
    walk(c.children[1])
  }
  walk(sheet.cutTree)
  const placements = new Map(sheet.placements.map((p) => [p.uid, p]))

  const describe = (node: SplitNode, level: number, c: CutNode): string | null => {
    if (!hasPiece(c)) {
      if (c.w <= 0 || c.h <= 0) return null
      return `${isScrap(c.w, c.h, settings.minOffcut) ? 'waste' : 'offcut'} ${size(c.w, c.h)}`
    }
    if (c.kind === 'leaf') {
      const p = placements.get(c.placementUid!)
      const letter = p ? (styles.get(p.pieceId)?.letter ?? '?') : '?'
      return `${letter} ${size(c.w, c.h)}`
    }
    // The rest of a parallel chain is released by a later cut of the same chain.
    if (c.dir === node.dir) return null
    return `${level === 1 ? 'strip' : 'panel'} ${size(c.w, c.h)}`
  }

  const released = (node: SplitNode, level: number): string[] => {
    const out = node.children.map((c) => describe(node, level, c)).filter((d): d is string => d !== null)
    if (out.length > 0) return out
    // Only the rest of a chain remains: an end trim (kerf only), or a plain split.
    const [a, b] = node.children
    const rest = a.kind === 'split' && a.dir === node.dir ? a : b
    return [a.w * a.h === 0 || b.w * b.h === 0 ? 'end trim (kerf only)' : `rest ${size(rest.w, rest.h)}`]
  }

  return cutListRows(sheet, settings.kerf).map((r) => {
    const s = r.segment
    const k = s.dir === 'v' ? key('v', s.x1, s.y1, s.y2) : key('h', s.y1, s.x1, s.x2)
    const node = byKey.get(k)?.shift()
    return {
      segment: s,
      distanceFromEdge: r.distanceFromEdge,
      fromPanelEdge: node ? r.distanceFromEdge - (s.dir === 'v' ? node.x : node.y) : null,
      length: r.length,
      results: node ? released(node, s.level) : [],
    }
  })
}

// ---------------------------------------------------------------------------
// Tables

function legendSection(sheet: Sheet, pieces: Piece[], styles: Map<string, PieceStyle>): Section {
  const count = new Map<string, number>()
  for (const p of sheet.placements) count.set(p.pieceId, (count.get(p.pieceId) ?? 0) + 1)
  const rows: Row[] = pieces
    .filter((p) => count.has(p.id))
    .map((p) => ({ p, letter: styles.get(p.id)?.letter ?? '?' }))
    .sort((a, b) => a.letter.length - b.letter.length || a.letter.localeCompare(b.letter))
    .map(({ p, letter }) => ({
      cells: [letter, size(p.w, p.h), String(count.get(p.id)), p.label ?? ''],
      attrs: `class="legend-row" data-letter="${esc(letter)}"`,
    }))
  return {
    title: 'Pieces on this sheet',
    columns: [
      { title: 'Letter', weight: 10 },
      { title: 'Size (mm)', weight: 22 },
      { title: 'Qty', weight: 8, align: 'end' },
      { title: 'Label', weight: 40 },
    ],
    rows,
    emptyText: 'No pieces on this sheet.',
  }
}

function cutSection(sheet: Sheet, cuts: SheetCut[], settings: Settings): Section {
  const partial = cuts.some((c) => c.segment.type !== 'full')
  const columns: Section['columns'] = [
    { title: '#', weight: 6, align: 'end' },
    { title: 'Dir', weight: 7 },
    ...(partial ? [{ title: 'Type', weight: 9 }] : []),
    { title: 'From edge', weight: 13, align: 'end' as const },
    { title: 'From panel', weight: 13, align: 'end' as const },
    ...(partial
      ? [
          { title: 'Start', weight: 15, align: 'end' as const },
          { title: 'Stop', weight: 15, align: 'end' as const },
        ]
      : [{ title: 'Length', weight: 11, align: 'end' as const }]),
    { title: 'Releases', weight: 40 },
  ]
  const rows: Row[] = []
  const t = settings.edgeTrim
  if (t > 0 && cuts.length + sheet.placements.length > 0) {
    const u = usableRect(sheet, settings)
    rows.push({
      cells: [],
      note: `0. Trim all four edges by ${mm(t)} mm first (leaves ${size(u.w, u.h)}).`,
      bold: true,
      attrs: 'class="trim-note"',
    })
  }
  for (const c of cuts) {
    const s = c.segment
    rows.push({
      cells: [
        String(s.order),
        s.dir === 'v' ? 'V' : 'H',
        ...(partial ? [s.type] : []),
        mm(c.distanceFromEdge),
        c.fromPanelEdge === null ? '' : mm(c.fromPanelEdge),
        ...(partial ? [`${mm(s.x1)}, ${mm(s.y1)}`, `${mm(s.x2)}, ${mm(s.y2)}`] : [mm(c.length)]),
        c.results.join(', '),
      ],
      attrs: `class="cut-row" data-order="${s.order}" data-level="${s.level}" data-type="${s.type}" data-distance="${mm(c.distanceFromEdge)}"`,
    })
  }
  return {
    title: 'Cut list',
    columns,
    rows,
    emptyText: sheet.cutTree
      ? 'No cuts needed.'
      : 'No guillotine cut order (partial cuts). Cut along the piece edges shown.',
  }
}

function offcutSection(sheet: Sheet, settings: Settings): Section {
  const offs = usableOffcuts(sheet, settings)
  return {
    title: sheet.cutTree ? 'Usable offcuts' : 'Usable offcuts (areas may overlap)',
    columns: [
      { title: 'Size (mm)', weight: 25 },
      { title: 'At x, y (from top left)', weight: 40 },
    ],
    rows: offs.map((o) => ({
      cells: [size(o.w, o.h), `${mm(o.x)}, ${mm(o.y)}`],
      attrs: 'class="offcut-row"',
    })),
    emptyText: 'None.',
  }
}

function sections(sheet: Sheet, ctx: Omit<CuttingSheetContext, 'pageMm'>, cuts: SheetCut[]): Section[] {
  const styles = pieceStyles(ctx.pieces)
  return [
    legendSection(sheet, ctx.pieces, styles),
    cutSection(sheet, cuts, ctx.settings),
    offcutSection(sheet, ctx.settings),
  ]
}

// ---------------------------------------------------------------------------
// Page planning

interface Plan {
  scale: number
  /** Top-left of the sheet drawing on the page. */
  origin: { x: number; y: number }
  /** Column boxes for the tables on the drawing page. */
  tableBoxes: Box[]
  /** Tables fit on the drawing page. */
  fits: boolean
  drawArea: number
}

const contentBox = (page: { w: number; h: number }): Box => ({
  x: MARGIN,
  y: MARGIN + HEADER_H,
  w: page.w - 2 * MARGIN,
  h: page.h - 2 * MARGIN - HEADER_H - FOOTER_H,
})

function fitScale(sw: number, sh: number, bw: number, bh: number): number | null {
  for (const s of SCALES) if (sw / s + DIM_LEFT + DIM_PAD <= bw && sh / s + DIM_TOP + DIM_PAD <= bh) return s
  return null
}

function columns(b: Box, minW: number): Box[] {
  const k = Math.max(1, Math.min(3, Math.floor((b.w + GAP) / (minW + GAP))))
  // Very wide single columns read badly: cap at 150 mm.
  const w = Math.min(150, (b.w - GAP * (k - 1)) / k)
  return Array.from({ length: k }, (_, i) => ({ x: b.x + i * (w + GAP), y: b.y, w, h: b.h }))
}

function tablesFit(secs: Section[], boxes: Box[]): boolean {
  if (boxes.length === 0) return false
  // Each extra column costs a repeated title and header.
  const need = tablesHeight(secs, boxes[0].w) + (boxes.length - 1) * 8
  return need <= boxes.reduce((s, b) => s + b.h, 0)
}

function planPage(page: { w: number; h: number }, sheet: Sheet, secs: Section[]): Plan {
  const c = contentBox(page)
  const sw = sheet.w / UNITS_PER_MM
  const sh = sheet.h / UNITS_PER_MM
  const plans: Plan[] = []

  // Tables beside the drawing.
  const sBeside = fitScale(sw, sh, c.w - TABLE_MIN_W - GAP, c.h)
  if (sBeside !== null) {
    const used = DIM_LEFT + sw / sBeside + DIM_PAD
    const tb: Box = { x: c.x + used + GAP, y: c.y, w: c.w - used - GAP, h: c.h }
    const boxes = columns(tb, TABLE_MIN_W)
    plans.push({
      scale: sBeside,
      origin: { x: c.x + DIM_LEFT, y: c.y + DIM_TOP },
      tableBoxes: boxes,
      fits: tablesFit(secs, boxes),
      drawArea: (sw / sBeside) * (sh / sBeside),
    })
  }
  // Tables under the drawing.
  const sUnder = fitScale(sw, sh, c.w, c.h - TABLE_MIN_H - GAP)
  if (sUnder !== null) {
    const usedW = DIM_LEFT + sw / sUnder + DIM_PAD
    const usedH = DIM_TOP + sh / sUnder + DIM_PAD
    const tb: Box = { x: c.x, y: c.y + usedH + GAP, w: c.w, h: c.h - usedH - GAP }
    const boxes = columns(tb, TABLE_MIN_W)
    plans.push({
      scale: sUnder,
      origin: { x: c.x + (c.w - usedW) / 2 + DIM_LEFT, y: c.y + DIM_TOP },
      tableBoxes: boxes,
      fits: tablesFit(secs, boxes),
      drawArea: (sw / sUnder) * (sh / sUnder),
    })
  }
  if (plans.length === 0) {
    // Nothing fits: smallest scale, tables on continuation pages.
    const s = SCALES[SCALES.length - 1]
    return {
      scale: s,
      origin: { x: c.x + DIM_LEFT, y: c.y + DIM_TOP },
      tableBoxes: [],
      fits: false,
      drawArea: 0,
    }
  }
  plans.sort(comparePlans)
  return plans[0]
}

/** Larger drawing scale first, then tables fitting on the page, then more table room. */
function comparePlans(a: Plan, b: Plan): number {
  if (a.scale !== b.scale) return a.scale - b.scale
  if (a.fits !== b.fits) return a.fits ? -1 : 1
  const room = (p: Plan) => p.tableBoxes.reduce((s, x) => s + x.w * x.h, 0)
  return room(b) - room(a)
}

/**
 * Pick portrait or landscape for a sheet: the larger drawing scale wins, then
 * the orientation where the tables fit on the page, then landscape.
 */
export function choosePageMm(
  sheet: Sheet,
  ctx: Omit<CuttingSheetContext, 'pageMm'>,
  paper: PaperSize = 'A4',
): { w: number; h: number } {
  const secs = sections(sheet, ctx, sheetCuts(sheet, ctx.pieces, ctx.settings))
  const land = paperMm(paper, 'landscape')
  const port = paperMm(paper, 'portrait')
  const pl = planPage(land, sheet, secs)
  const pp = planPage(port, sheet, secs)
  return comparePlans(pp, pl) < 0 ? port : land
}

// ---------------------------------------------------------------------------
// Drawing

function header(
  page: { w: number; h: number },
  ctx: CuttingSheetContext,
  sheet: Sheet,
  scale: number,
  cont: string,
) {
  const x = MARGIN
  const right = page.w - MARGIN
  const out: string[] = []
  // Scale bar: a round real length drawn 20–50 mm long, for checking the print.
  const real = [5000, 2000, 1000, 500, 250, 200, 100, 50].find((r) => r / scale <= 50) ?? 50
  const bar = real / scale
  const nameMax = Math.floor((right - x - bar - 30) / (5 * 0.56))
  const name = ctx.projectName.trim() || 'Untitled project'
  out.push(
    text(x, MARGIN + 5, name.length > nameMax ? name.slice(0, nameMax - 1) + '…' : name, {
      size: 5,
      weight: 'bold',
      attrs: 'class="hdr-name"',
    }),
  )
  const by = MARGIN + 4
  out.push(
    `<g class="scale-bar" data-real-mm="${real}" data-drawn-mm="${n(bar)}">`,
    line(right - bar, by, right, by, 0.5),
    line(right - bar, by - 1.2, right - bar, by + 1.2, 0.25),
    line(right, by - 1.2, right, by + 1.2, 0.25),
    line(right - bar / 2, by - 0.7, right - bar / 2, by + 0.7, 0.2),
    text(right - bar, by - 1.8, '0', { size: 2.2, anchor: 'middle' }),
    text(right, by - 1.8, `${real} mm`, { size: 2.2, anchor: 'end' }),
    text(right - bar - 2, by + 0.8, `Scale 1:${scale}`, { size: 2.6, anchor: 'end', weight: 'bold' }),
    '</g>',
  )
  const t = ctx.settings.edgeTrim
  const info = [
    `Sheet ${ctx.sheetIndex + 1} of ${ctx.sheetCount}${cont}`,
    `${size(sheet.w, sheet.h)} mm`,
    `Units: mm`,
    `Kerf ${mm(ctx.settings.kerf)} mm`,
    ...(t > 0 ? [`Edge trim ${mm(t)} mm`] : []),
    `Scale 1:${scale}`,
    ctx.date,
  ]
  out.push(text(x, MARGIN + 11.5, info.join('   ·   '), { size: 3, attrs: 'class="hdr-info"' }))
  out.push(line(x, MARGIN + HEADER_H - 3, right, MARGIN + HEADER_H - 3, 0.3))
  return out.join('')
}

function footer(page: { w: number; h: number }, settings: Settings, scale: number) {
  const y = page.h - MARGIN + 1
  return (
    text(
      MARGIN,
      y,
      `Print at 100% (actual size, no "fit to page"): 10 mm on paper = ${10 * scale} mm on the sheet. ` +
        `Cut numbers give the order. Heavy lines = first-level cuts.`,
      { size: 2.1, fill: '#333' },
    ) +
    text(
      MARGIN,
      y + 3,
      `"From edge" is measured from the uncut sheet's left (V) or top (H) edge; "From panel" from the edge of the panel ` +
        `being cut (fence setting). Each cut removes ${mm(settings.kerf)} mm of kerf right after (right of / below) its line.`,
      { size: 2.1, fill: '#333' },
    )
  )
}

const CUT_WIDTH = (level: number) => (level <= 1 ? 0.7 : level === 2 ? 0.4 : 0.25)

/** Draw one cut segment. Switches on the cut type (partial cuts extension point). */
function drawCut(s: CutSegment, px: (v: Len) => number, py: (v: Len) => number): string {
  const x1 = px(s.x1)
  const y1 = py(s.y1)
  const x2 = px(s.x2)
  const y2 = py(s.y2)
  const w = CUT_WIDTH(s.level)
  const attrs = `class="cut cut-l${Math.min(s.level, 3)}" data-order="${s.order}" data-level="${s.level}" data-type="${s.type}"`
  let body: string
  switch (s.type) {
    case 'full':
      body = line(x1, y1, x2, y2, w)
      break
    case 'stop': {
      // Dashed, with a perpendicular tick where the blade stops (the end point).
      const len = Math.hypot(x2 - x1, y2 - y1) || 1
      const ux = (x2 - x1) / len
      const uy = (y2 - y1) / len
      body =
        line(x1, y1, x2, y2, w, 'stroke-dasharray="2,1"') +
        line(x2 - uy * 1.5, y2 + ux * 1.5, x2 + uy * 1.5, y2 - ux * 1.5, w)
      break
    }
    case 'plunge':
      body = line(x1, y1, x2, y2, w, 'stroke-dasharray="0.4,0.8" stroke-linecap="round"')
      break
  }
  return `<g ${attrs}>${body}</g>`
}

interface Label {
  x: number
  y: number
}

/** Place ordinate labels along one axis: keep order, at least `gap` apart, within [lo, hi]. */
function spreadLabels(pos: number[], gap: number, lo: number, hi: number): number[] {
  const out = pos.map((p) => Math.max(lo, p))
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + gap)
  for (let i = out.length - 1; i >= 0; i--) {
    const cap = i === out.length - 1 ? hi : out[i + 1] - gap
    out[i] = Math.min(out[i], cap)
  }
  return out
}

function drawing(
  sheet: Sheet,
  ctx: CuttingSheetContext,
  cuts: SheetCut[],
  scale: number,
  o: { x: number; y: number },
) {
  const settings = ctx.settings
  const styles = pieceStyles(ctx.pieces)
  const k = UNITS_PER_MM * scale
  const px = (v: Len) => o.x + v / k
  const py = (v: Len) => o.y + v / k
  const sw = sheet.w / k
  const sh = sheet.h / k
  const id = `s${ctx.sheetIndex}`
  const out: string[] = []

  const defs =
    `<pattern id="${id}-hatch" patternUnits="userSpaceOnUse" width="2" height="2">` +
    `<path d="M0,2 L2,0 M-0.5,0.5 L0.5,-0.5 M1.5,2.5 L2.5,1.5" stroke="#777" stroke-width="0.15"/></pattern>` +
    `<pattern id="${id}-scrap" patternUnits="userSpaceOnUse" width="1" height="1">` +
    `<rect x="0" y="0" width="1" height="1" fill="#ddd"/>` +
    `<path d="M0,1 L1,0 M-0.25,0.25 L0.25,-0.25 M0.75,1.25 L1.25,0.75" stroke="#444" stroke-width="0.15"/></pattern>`

  out.push(`<g class="drawing" data-scale="${scale}">`)
  out.push(rect({ x: o.x, y: o.y, w: sw, h: sh }, 'fill="#fff"'))

  // Edge trim band (scrap) and the usable area outline.
  const t = settings.edgeTrim
  if (t > 0) {
    const u = usableRect(sheet, settings)
    out.push(
      `<path class="trim" fill-rule="evenodd" fill="url(#${id}-scrap)" d="M${n(o.x)},${n(o.y)} h${n(sw)} v${n(sh)} h${n(-sw)} Z ` +
        `M${n(px(u.x))},${n(py(u.y))} h${n(u.w / k)} v${n(u.h / k)} h${n(-u.w / k)} Z"/>`,
    )
    out.push(
      rect(
        { x: px(u.x), y: py(u.y), w: u.w / k, h: u.h / k },
        'fill="none" stroke="#000" stroke-width="0.2" stroke-dasharray="1.5,1"',
      ),
    )
  }

  // Leftovers: usable offcuts lightly hatched with their size; scrap darker.
  for (const l of leftovers(sheet, settings)) {
    const b = { x: px(l.x), y: py(l.y), w: l.w / k, h: l.h / k }
    out.push(
      rect(
        b,
        `class="${l.scrap ? 'scrap' : 'offcut'}" fill="url(#${id}-${l.scrap ? 'scrap' : 'hatch'})" stroke="#555" stroke-width="0.1"`,
      ),
    )
    if (!l.scrap && sheet.cutTree) {
      const s = size(l.w, l.h)
      const fs = Math.min(2.4, (b.w - 1) / (s.length * 0.56), b.h - 0.6)
      if (fs >= 1.3) {
        out.push(
          rect(
            {
              x: b.x + b.w / 2 - textWidth(s, fs) / 2 - 0.5,
              y: b.y + b.h / 2 - fs * 0.6,
              w: textWidth(s, fs) + 1,
              h: fs * 1.2,
            },
            'fill="#fff"',
          ),
        )
        out.push(
          text(b.x + b.w / 2, midBaseline(b.y + b.h / 2, fs), s, {
            size: fs,
            anchor: 'middle',
            fill: '#333',
          }),
        )
      }
    }
  }

  // Pieces: light fill, letter (+ label) and placed size.
  const pieceById = new Map(ctx.pieces.map((p) => [p.id, p]))
  for (const p of sheet.placements) {
    const st = styles.get(p.pieceId)
    const letter = st?.letter ?? '?'
    const label = pieceById.get(p.pieceId)?.label
    const b = { x: px(p.x), y: py(p.y), w: p.w / k, h: p.h / k }
    const parts: string[] = [
      rect(b, `fill="${lighten(st?.color ?? '#cccccc', 0.55)}" stroke="#333" stroke-width="0.15"`),
    ]
    const dims = size(p.w, p.h)
    const cx = b.x + b.w / 2
    const cy = b.y + b.h / 2
    // Two lines, horizontal or turned 90° for tall narrow pieces, whichever is larger.
    const fit2 = (W: number, H: number) => Math.min(2.6, (W - 1) / (dims.length * 0.56), (H - 0.8) / 2.4)
    const fsH = fit2(b.w, b.h)
    const fsV = fit2(b.h, b.w)
    const vertical = fsV > fsH * 1.2
    const fs = vertical ? fsV : fsH
    const rot = vertical ? -90 : 0
    const along = vertical ? b.h : b.w
    if (fs >= 1.3) {
      const head = label && textWidth(`${letter} ${label}`, fs) <= along - 1 ? `${letter} ${label}` : letter
      const g = `<g${rot ? ` transform="rotate(${rot} ${n(cx)} ${n(cy)})"` : ''}>`
      parts.push(
        g +
          text(cx, midBaseline(cy - fs * 0.6, fs), head, { size: fs, anchor: 'middle', weight: 'bold' }) +
          text(cx, midBaseline(cy + fs * 0.6, fs), dims, { size: fs, anchor: 'middle' }) +
          '</g>',
      )
    } else {
      const fsA = Math.min(2.6, (b.w - 0.4) / (letter.length * 0.7), b.h - 0.4)
      if (fsA >= 1.2) {
        parts.push(text(cx, midBaseline(cy, fsA), letter, { size: fsA, anchor: 'middle', weight: 'bold' }))
      } else {
        // Too small for text: a leader to the letter.
        parts.push(line(cx, cy, cx + 3, cy - 3, 0.15))
        parts.push(text(cx + 3.3, cy - 3.2, letter, { size: 2, weight: 'bold' }))
      }
    }
    out.push(
      `<g class="piece" data-uid="${esc(p.uid)}" data-letter="${esc(letter)}" data-size="${esc(dims)}">${parts.join('')}</g>`,
    )
  }

  // Cuts, heaviest last so they sit on top.
  const segs = cuts.map((c) => c.segment)
  for (const s of [...segs].sort((a, b) => b.level - a.level)) out.push(drawCut(s, px, py))

  out.push(
    rect(
      { x: o.x, y: o.y, w: sw, h: sh },
      `id="${id}-outline" class="sheet-outline" fill="none" stroke="#000" stroke-width="0.5"`,
    ),
  )

  // Numbered circles, at the segment midpoint or slid along it to avoid overlaps.
  const placed: (Label & { r: number })[] = []
  for (const s of segs) {
    const x1 = px(s.x1)
    const y1 = py(s.y1)
    const x2 = px(s.x2)
    const y2 = py(s.y2)
    const len = Math.hypot(x2 - x1, y2 - y1)
    const ux = len > 0 ? (x2 - x1) / len : 0
    const uy = len > 0 ? (y2 - y1) / len : 0
    // Smaller circles on short cuts, so dense areas stay readable.
    const R = len < 8 ? 1.25 : 1.6
    const mx = (x1 + x2) / 2
    const my = (y1 + y2) / 2
    let best: Label = { x: mx, y: my }
    for (let i = 0; i < 24; i++) {
      const step = (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * (2 * R + 0.4)
      if (Math.abs(step) > len / 2) continue
      const c = { x: mx + ux * step, y: my + uy * step }
      if (placed.every((q) => Math.hypot(q.x - c.x, q.y - c.y) >= q.r + R + 0.2)) {
        best = c
        break
      }
    }
    placed.push({ ...best, r: R })
    const label = String(s.order)
    const fs = (label.length >= 3 ? 1.6 : 2) * (R / 1.6)
    out.push(
      `<g class="cut-number" data-order="${s.order}">` +
        `<circle cx="${n(best.x)}" cy="${n(best.y)}" r="${R}" fill="#fff" stroke="#000" stroke-width="${s.level <= 1 ? 0.35 : 0.2}"/>` +
        text(best.x, midBaseline(best.y, fs), label, { size: fs, anchor: 'middle', weight: 'bold' }) +
        '</g>',
    )
  }

  // Ordinate dimensions along the top (V cuts) and left (H cuts): levels 1–2.
  // Without a cut tree: the piece edges instead.
  const uniq = (v: number[]) => [...new Set(v)].sort((a, b) => a - b)
  let xs: number[]
  let ys: number[]
  if (sheet.cutTree) {
    xs = uniq(
      cuts.filter((c) => c.segment.dir === 'v' && c.segment.level <= 2).map((c) => c.distanceFromEdge),
    )
    ys = uniq(
      cuts.filter((c) => c.segment.dir === 'h' && c.segment.level <= 2).map((c) => c.distanceFromEdge),
    )
  } else {
    xs = uniq(sheet.placements.flatMap((p) => [p.x, p.x + p.w])).filter((v) => v > 0 && v < sheet.w)
    ys = uniq(sheet.placements.flatMap((p) => [p.y, p.y + p.h])).filter((v) => v > 0 && v < sheet.h)
  }
  const fsO = 2
  const lxs = spreadLabels(xs.map(px), 2.5, o.x - 1, o.x + sw + 6)
  xs.forEach((v, i) => {
    const x = px(v)
    const lx = lxs[i]
    out.push(
      `<g class="ordinate ordinate-x" data-mm="${mm(v)}">` +
        line(x, o.y - 0.5, x, o.y - 2.2, 0.15) +
        line(x, o.y - 2.2, lx, o.y - 3.6, 0.15) +
        text(lx + fsO * 0.35, o.y - 4, mm(v), { size: fsO, rotate: -90 }) +
        '</g>',
    )
  })
  const lys = spreadLabels(ys.map(py), 2.5, o.y - 1, o.y + sh + 6)
  ys.forEach((v, i) => {
    const y = py(v)
    const ly = lys[i]
    out.push(
      `<g class="ordinate ordinate-y" data-mm="${mm(v)}">` +
        line(o.x - 0.5, y, o.x - 2.2, y, 0.15) +
        line(o.x - 2.2, y, o.x - 3.6, ly, 0.15) +
        text(o.x - 4, midBaseline(ly, fsO), mm(v), { size: fsO, anchor: 'end' }) +
        '</g>',
    )
  })

  // Overall width (top) and height (left) with arrows.
  const dy = o.y - 14
  out.push(
    `<g class="dim dim-width" data-mm="${mm(sheet.w)}">` +
      line(o.x, o.y - 1, o.x, dy - 1, 0.15) +
      line(o.x + sw, o.y - 1, o.x + sw, dy - 1, 0.15) +
      line(o.x, dy, o.x + sw, dy, 0.2) +
      arrow(o.x, dy, -1, 0) +
      arrow(o.x + sw, dy, 1, 0) +
      text(o.x + sw / 2, dy - 0.8, mm(sheet.w), { size: 2.6, anchor: 'middle', weight: 'bold' }) +
      '</g>',
  )
  const dx = o.x - 14
  out.push(
    `<g class="dim dim-height" data-mm="${mm(sheet.h)}">` +
      line(o.x - 1, o.y, dx - 1, o.y, 0.15) +
      line(o.x - 1, o.y + sh, dx - 1, o.y + sh, 0.15) +
      line(dx, o.y, dx, o.y + sh, 0.2) +
      arrow(dx, o.y, 0, -1) +
      arrow(dx, o.y + sh, 0, 1) +
      text(dx - 0.8, o.y + sh / 2, mm(sheet.h), {
        size: 2.6,
        anchor: 'middle',
        weight: 'bold',
        rotate: -90,
      }) +
      '</g>',
  )
  if (!sheet.cutTree) {
    out.push(
      text(o.x, o.y + sh + 4.5, 'No guillotine cut order (partial cuts): dimensions show piece edges.', {
        size: 2.4,
        weight: 'bold',
        attrs: 'class="no-tree-note"',
      }),
    )
  }
  out.push('</g>')
  return { body: out.join(''), defs }
}

// ---------------------------------------------------------------------------
// Public API

/**
 * All pages of one sheet's cutting sheet: the drawing page, then continuation
 * pages when the tables do not fit (2+ columns on landscape paper).
 */
export function cuttingSheetPages(sheet: Sheet, ctx: CuttingSheetContext): string[] {
  const cuts = sheetCuts(sheet, ctx.pieces, ctx.settings)
  const secs = sections(sheet, ctx, cuts)
  const page = ctx.pageMm
  const plan = planPage(page, sheet, secs)
  const contBoxes = columns(contentBox(page), TABLE_MIN_W)
  const noRoom = plan.tableBoxes.length === 0
  const frags = flowTables(secs, (i) => (i === 0 && !noRoom ? plan.tableBoxes : contBoxes))
  // No table room on the drawing page at all: the tables start on page 2.
  const tablePages = noRoom ? ['', ...frags] : frags
  const { body, defs } = drawing(sheet, ctx, cuts, plan.scale, plan.origin)
  const total = tablePages.length
  const pages: string[] = []
  for (let i = 0; i < total; i++) {
    const cont = total > 1 ? `   (page ${i + 1} of ${total}${i > 0 ? ', cut list continued' : ''})` : ''
    const tableFrag = tablePages[i]
    const content =
      header(page, ctx, sheet, plan.scale, cont) +
      (i === 0 ? body : '') +
      `<g class="tables">${tableFrag}</g>` +
      footer(page, ctx.settings, plan.scale)
    pages.push(svgDocument(page, `<g class="page" data-page="${i + 1}">${content}</g>`, i === 0 ? defs : ''))
  }
  return pages
}

/** The drawing page of one sheet's cutting sheet (see `cuttingSheetPages` for long cut lists). */
export function cuttingSheetSvg(sheet: Sheet, ctx: CuttingSheetContext): string {
  return cuttingSheetPages(sheet, ctx)[0]
}

/** The drawing scale (1:n) chosen for a sheet on its page. */
export function scaleFor(sheet: Sheet, ctx: CuttingSheetContext): number {
  const cuts = sheetCuts(sheet, ctx.pieces, ctx.settings)
  return planPage(ctx.pageMm, sheet, sections(sheet, ctx, cuts)).scale
}
