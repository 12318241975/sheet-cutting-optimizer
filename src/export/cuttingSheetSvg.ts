/**
 * Shop-floor cutting sheet: one physical sheet drawn to a standard scale on a
 * paper page. Cuts are plain lines of one weight (no numbers); cut positions
 * are marked on the side of the sheet nearer each cut, always measured from
 * the sheet's left (V) or top (H) edge; pieces show their letter and a
 * legend lists letter, size, quantity and label. The cut list and usable
 * offcut tables are optional (`cutList`). Pure: returns SVG strings (1 user
 * unit = 1 mm on paper) with presentation attributes only, no CSS, so the
 * app's (dark) styles can't reach them; it runs in Node and in tests. The
 * PDF and PNG exporters render these.
 *
 * Partial cuts: `segmentsForSheet` is the one place that derives cut
 * segments for a sheet without a cut tree (`sheetSegments` from cutTree, the
 * same segments the score counts). Drawing (`drawCut`) and the table
 * (`cutSection`) switch on `CutSegment.type`: 'stop' is dashed with a
 * perpendicular tick where it stops, 'plunge' is dotted, and a Type / Start /
 * Stop column appears whenever a segment is not 'full'. The position marks
 * include every derived cut, plus where each stop / plunge cut starts and
 * stops (when that is inside the sheet).
 */
import {
  buildCutList,
  cutListRows,
  isScrap,
  leftovers,
  sheetSegments,
  usableOffcuts,
  usableRect,
} from '../cutTree'
import { pieceStyles } from '../pieceStyle'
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
  wrapText,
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
  /**
   * Print the cut list and offcut tables next to the drawing.
   * Default false: the drawing and its piece legend fill the page.
   */
  cutList?: boolean
}

/** Standard drawing scales (1:n), largest drawing first. 1:100 is a last resort. */
export const SCALES = [5, 10, 20, 25, 50, 100] as const

const HEADER_H = 18
const FOOTER_H = 8
/** Room above / left of the ordinate labels for the overall width / height dimension. */
const OVERALL = 7
/** From the sheet edge to the first row of ordinate labels (the leader). */
const ORD_GAP = 4
const DIM_PAD = 2
/** Ordinate label font size, mm. */
const FS_ORD = 2
/** Most rows of ordinate labels per axis; each extra row widens the margin. */
const MAX_ROWS = 3
/**
 * Least distance between neighbouring ordinate labels (any row) for 1, 2, 3
 * rows. Labels in one row are always at least ROW_GAP[0] apart; with more
 * rows the leader of a label in an outer row passes between inner-row labels.
 */
const ROW_GAP = [2.5, 1.35, 0.95]
/** Font size and line height of the "no cut order" note under the drawing. */
const NOTE_FS = 2.2
const NOTE_LH = 2.9
const TABLE_MIN_W = 100
const TABLE_MIN_H = 45
const GAP = 6

const mm = (len: Len) => formatMm(len)
const size = (w: Len, h: Len) => `${mm(w)} × ${mm(h)}`

// ---------------------------------------------------------------------------
// Cuts

/**
 * Cut segments of a sheet in cutting order. With a cut tree: its full cuts.
 * Without one: the derived full / stop / plunge segments when partial cuts
 * are allowed, none when they are off (the sheet then carries a warning).
 */
export function segmentsForSheet(sheet: Sheet, settings: Settings): CutSegment[] {
  if (sheet.cutTree) return buildCutList(sheet.cutTree)
  if (settings.partialCuts === 'off') return []
  return sheetSegments(sheet, settings).segments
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
    return segmentsForSheet(sheet, settings).map((segment) => ({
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
// Tables (only with `cutList: true`)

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
    emptyText: emptyCutsText(sheet, settings),
  }
}

function emptyCutsText(sheet: Sheet, settings: Settings): string {
  const note = sheet.cutTree ? null : noTreeNote(sheet, settings)
  return note ? `${note} Cut along the piece edges shown.` : 'No cuts needed.'
}

/**
 * Note for a sheet without a cut tree: with partial cuts off, that it needs
 * them; otherwise which partial cuts it needs, from its derived segments
 * (null when it needs none).
 */
function noTreeNote(sheet: Sheet, settings: Settings): string | null {
  if (settings.partialCuts === 'off')
    return "This sheet can't be cut with straight full-length cuts: it needs partial cuts (turn them on in Settings, or edit the layout)."
  const { stop, plunge } = sheetSegments(sheet, settings)
  if (plunge > 0)
    return stop > 0 ? 'This sheet requires stop and plunge cuts.' : 'This sheet requires plunge cuts.'
  return stop > 0 ? 'This sheet requires stop cuts.' : null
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

/** Tables printed beside the drawing (none by default). The piece legend is separate and always shown. */
function sections(sheet: Sheet, ctx: Omit<CuttingSheetContext, 'pageMm'>, cuts: SheetCut[]): Section[] {
  if (!ctx.cutList) return []
  return [cutSection(sheet, cuts, ctx.settings), offcutSection(sheet, ctx.settings)]
}

// ---------------------------------------------------------------------------
// Piece legend (always shown): letter → size → quantity → label

interface LegendRow {
  letter: string
  color: string
  size: string
  qty: number
  label: string
}

interface LegendSpec {
  rows: LegendRow[]
  /** Column widths: swatch + letter, size, qty, label. */
  widths: [number, number, number, number]
  /** Width of one legend column (all four columns of the table). */
  colW: number
}

/** Legend font size, row height, title height and gap between legend columns, mm. */
const LFS = 2.4
const LLH = 3.4
const LTITLE = 4.5
const LGAP = 5
const LEGEND_TITLE = 'Pieces on this sheet'
/** Longest label column, mm; longer labels are shortened with "…". */
const LABEL_MAX = 40

function legendSpec(sheet: Sheet, pieces: Piece[]): LegendSpec | null {
  const styles = pieceStyles(pieces)
  const count = new Map<string, number>()
  for (const p of sheet.placements) count.set(p.pieceId, (count.get(p.pieceId) ?? 0) + 1)
  const rows: LegendRow[] = pieces
    .filter((p) => count.has(p.id))
    .map((p) => {
      const st = styles.get(p.id)
      return {
        letter: st?.letter ?? '?',
        color: st?.color ?? '#cccccc',
        size: size(p.w, p.h),
        qty: count.get(p.id)!,
        label: p.label?.trim() ?? '',
      }
    })
    .sort((a, b) => a.letter.length - b.letter.length || a.letter.localeCompare(b.letter))
  if (rows.length === 0) return null
  const widest = (xs: string[]) => Math.max(0, ...xs.map((s) => textWidth(s, LFS)))
  const w0 = Math.max(6, widest(rows.map((r) => r.letter)) * 1.2 + 2.5)
  const w1 = Math.max(widest(['Size (mm)']), widest(rows.map((r) => r.size))) + 3
  const w2 = Math.max(widest(['Qty']), widest(rows.map((r) => String(r.qty)))) + 3
  const labels = rows.map((r) => r.label).filter((l) => l !== '')
  const w3 = labels.length > 0 ? Math.min(LABEL_MAX, Math.max(widest(['Label']), widest(labels))) : 0
  const widths: LegendSpec['widths'] = [w0, w1, w2, w3]
  const colW = Math.max(w0 + w1 + w2 + w3, textWidth(LEGEND_TITLE, 2.6) + 1)
  return { rows, widths, colW }
}

/** Where the legend goes on the page, with its size and column split. */
interface LegendBox extends Box {
  side: 'right' | 'below'
  cols: number
  perCol: number
}

function legendBox(spec: LegendSpec, perCol: number, side: LegendBox['side']): LegendBox {
  const n = spec.rows.length
  const cols = Math.ceil(n / perCol)
  return {
    x: 0,
    y: 0,
    w: cols * spec.colW + (cols - 1) * LGAP,
    h: LTITLE + (Math.min(n, perCol) + 1) * LLH,
    side,
    cols,
    perCol,
  }
}

/** Legend beside the drawing: as many rows per column as `maxH` allows. */
const legendBeside = (spec: LegendSpec, maxH: number) =>
  legendBox(spec, Math.max(1, Math.floor((maxH - LTITLE) / LLH) - 1), 'right')

/** Legend under the drawing: as many columns as `maxW` allows, so it is as short as possible. */
function legendUnder(spec: LegendSpec, maxW: number): LegendBox {
  const n = spec.rows.length
  const cols = Math.max(1, Math.min(n, Math.floor((maxW + LGAP) / (spec.colW + LGAP))))
  return legendBox(spec, Math.ceil(n / cols), 'below')
}

function drawLegend(spec: LegendSpec, b: LegendBox): string {
  const [w0, w1, w2, w3] = spec.widths
  const maxChars = Math.max(2, Math.floor(w3 / (LFS * 0.56)))
  const short = (s: string) => (s.length > maxChars ? s.slice(0, maxChars - 1) + '…' : s)
  const out: string[] = [
    `<g class="legend" data-side="${b.side}">`,
    text(b.x, b.y + 3, LEGEND_TITLE, { size: 2.6, weight: 'bold' }),
  ]
  const rowMid = (j: number) => b.y + LTITLE + j * LLH + LLH / 2
  for (let c = 0; c < b.cols; c++) {
    const x = b.x + c * (spec.colW + LGAP)
    const rows = spec.rows.slice(c * b.perCol, (c + 1) * b.perCol)
    if (rows.length === 0) continue
    const hy = midBaseline(rowMid(0), LFS)
    out.push(
      text(x + w0, hy, 'Size (mm)', { size: LFS, fill: '#333' }),
      text(x + w0 + w1 + w2 - 2, hy, 'Qty', { size: LFS, fill: '#333', anchor: 'end' }),
      ...(w3 > 0 ? [text(x + w0 + w1 + w2, hy, 'Label', { size: LFS, fill: '#333' })] : []),
      line(x, b.y + LTITLE + LLH, x + spec.colW, b.y + LTITLE + LLH, 0.15),
    )
    rows.forEach((r, i) => {
      const cy = rowMid(i + 1)
      const y = midBaseline(cy, LFS)
      out.push(
        `<g class="legend-row" data-letter="${esc(r.letter)}" data-qty="${r.qty}">` +
          rect(
            { x, y: cy - LLH / 2 + 0.35, w: w0 - 1.5, h: LLH - 0.7 },
            `fill="${lighten(r.color, 0.55)}" stroke="#333" stroke-width="0.15"`,
          ) +
          text(x + (w0 - 1.5) / 2, y, r.letter, { size: LFS, anchor: 'middle', weight: 'bold' }) +
          text(x + w0, y, r.size, { size: LFS }) +
          text(x + w0 + w1 + w2 - 2, y, String(r.qty), { size: LFS, anchor: 'end' }) +
          (r.label && w3 > 0 ? text(x + w0 + w1 + w2, y, short(r.label), { size: LFS }) : '') +
          '</g>',
      )
    })
  }
  out.push('</g>')
  return out.join('')
}

// ---------------------------------------------------------------------------
// Ordinate dimensions

/** A position to dimension from the sheet edge, with the shallowest cut level there (1 = most important). */
interface Ordinate {
  v: Len
  level: number
}

type Side = 'top' | 'bottom' | 'left' | 'right'
const SIDES: Side[] = ['top', 'bottom', 'left', 'right']

/**
 * What the drawing dimensions, before any scale is chosen. Each side lists
 * the cut positions marked on it: V cuts (measured from the left edge) on
 * the top or bottom, H cuts (measured from the top edge) on the left or
 * right, whichever side of the sheet the cut is nearer.
 */
interface DimInput extends Record<Side, Ordinate[]> {
  /** Note under the drawing when there is no cut tree. */
  note: string | null
}

interface AxisLabel {
  v: Len
  /** Label position along the axis, mm on paper from the sheet origin. */
  at: number
  /** 0 = next to the sheet. */
  row: number
}

interface AxisDims {
  labels: AxisLabel[]
  rows: number
  /** Depth of one row of labels, mm. */
  rowSize: number
  /** Positions left out for lack of room (the cut list still has them). */
  dropped: number
}

/** Ordinate layout for one scale: labels per side and the margin each side needs. */
interface Dims {
  ax: Record<Side, AxisDims>
  m: Record<Side, number>
}

/** Side of the sheet nearer a vertical span [a, b] (top/bottom) or horizontal span (left/right). */
const nearSide = (a: Len, b: Len, max: Len, lo: Side, hi: Side): Side =>
  Math.min(a, b) <= max - Math.max(a, b) ? lo : hi

function dimInput(sheet: Sheet, cuts: SheetCut[], settings: Settings): DimInput {
  const entries: Record<Side, [Len, number][]> = { top: [], bottom: [], left: [], right: [] }
  const collect = (list: [Len, number][]): Ordinate[] => {
    const m = new Map<Len, number>()
    for (const [v, level] of list) m.set(v, Math.min(m.get(v) ?? Infinity, level))
    return [...m].map(([v, level]) => ({ v, level })).sort((a, b) => a.v - b.v)
  }
  let note: string | null = null
  if (sheet.cutTree || cuts.length > 0) {
    const u = usableRect(sheet, settings)
    for (const c of cuts) {
      const s = c.segment
      const side =
        s.dir === 'v'
          ? nearSide(s.y1, s.y2, sheet.h, 'top', 'bottom')
          : nearSide(s.x1, s.x2, sheet.w, 'left', 'right')
      entries[side].push([c.distanceFromEdge, s.level])
      if (s.type === 'full') continue
      // Where a stop / plunge cut starts and stops, measured from the top (V) or left (H) edge.
      if (s.dir === 'v') {
        const lr = nearSide(s.x1, s.x1, sheet.w, 'left', 'right')
        for (const v of [s.y1, s.y2]) if (v > u.y && v < u.y + u.h) entries[lr].push([v, s.level + 1])
      } else {
        const tb = nearSide(s.y1, s.y1, sheet.h, 'top', 'bottom')
        for (const v of [s.x1, s.x2]) if (v > u.x && v < u.x + u.w) entries[tb].push([v, s.level + 1])
      }
    }
    if (!sheet.cutTree && sheet.placements.length > 0) note = noTreeNote(sheet, settings)
  } else {
    // Without a cut tree: the piece edges, on the side nearer the piece (and a note, unless the sheet is empty).
    for (const p of sheet.placements) {
      const tb = nearSide(p.y, p.y + p.h, sheet.h, 'top', 'bottom')
      const lr = nearSide(p.x, p.x + p.w, sheet.w, 'left', 'right')
      for (const v of [p.x, p.x + p.w]) if (v > 0 && v < sheet.w) entries[tb].push([v, 1])
      for (const v of [p.y, p.y + p.h]) if (v > 0 && v < sheet.h) entries[lr].push([v, 1])
    }
    const why = sheet.placements.length > 0 ? noTreeNote(sheet, settings) : null
    if (why) note = `${why} Dimensions show piece edges.`
  }
  return {
    top: collect(entries.top),
    bottom: collect(entries.bottom),
    left: collect(entries.left),
    right: collect(entries.right),
    note,
  }
}

/**
 * Place labels along one axis: keep order, at least `gap` apart, within
 * [lo, hi], each as close to its anchor as possible (clusters of crowded
 * labels centre on their anchors). Null when they cannot fit.
 */
function spreadLabels(pos: number[], gap: number, lo: number, hi: number): number[] | null {
  if (pos.length === 0) return []
  if ((pos.length - 1) * gap > hi - lo + 1e-9) return null
  // sum = Σ (anchor − index in cluster × gap); the best start is its mean.
  const clusters: { start: number; n: number; sum: number }[] = []
  for (const p of pos) {
    let c = { start: 0, n: 1, sum: p }
    for (;;) {
      c.start = Math.min(Math.max(c.sum / c.n, lo), hi - (c.n - 1) * gap)
      const prev = clusters[clusters.length - 1]
      if (!prev || prev.start + prev.n * gap <= c.start + 1e-9) break
      clusters.pop()
      c = { start: 0, n: prev.n + c.n, sum: prev.sum + c.sum - c.n * prev.n * gap }
    }
    clusters.push(c)
  }
  return clusters.flatMap((c) => Array.from({ length: c.n }, (_, i) => c.start + i * gap))
}

/** Indices 0..n-1 in coarse-to-fine order (ends, middle, quarters, …), so any prefix covers the range evenly. */
function bisectionOrder(n: number): number[] {
  if (n <= 0) return []
  const out = n === 1 ? [0] : [0, n - 1]
  const queue: [number, number][] = [[0, n - 1]]
  while (queue.length) {
    const [a, b] = queue.shift()!
    if (b - a < 2) continue
    const m = (a + b) >> 1
    out.push(m)
    queue.push([a, m], [m, b])
  }
  return out
}

const labelDepth = (ords: Ordinate[]) => Math.max(0, ...ords.map((o) => textWidth(mm(o.v), FS_ORD))) + 1

/** Farthest a label may sit from its cut along the axis, mm on paper. */
const MAX_SHIFT = 5

const maxShift = (pos: number[], at: number[]) => pos.reduce((m, p, i) => Math.max(m, Math.abs(at[i] - p)), 0)

/**
 * Lay out one side's labels in up to `maxRows` staggered rows. All labels if
 * they fit no more than MAX_SHIFT from their cuts (fewest rows first);
 * otherwise the most rows, dropping the deepest cut levels first (each level
 * thinned evenly), then clamped to [lo, hi].
 */
function layoutAxis(ords: Ordinate[], k: number, lo: number, hi: number, maxRows: number): AxisDims {
  const rowSize = labelDepth(ords)
  const build = (keep: Ordinate[], rows: number, at: number[]): AxisDims => {
    // Each label goes in the innermost row where it is ROW_GAP[0] clear of that row's last label.
    const last: number[] = Array.from({ length: rows }, () => -Infinity)
    const labels = keep.map((o, i) => {
      let row = last.findIndex((l) => at[i] - l >= ROW_GAP[0] - 1e-9)
      if (row < 0) row = rows - 1
      last[row] = at[i]
      return { v: o.v, at: at[i], row }
    })
    const used = labels.reduce((m, l) => Math.max(m, l.row + 1), 1)
    return { labels, rows: used, rowSize, dropped: ords.length - keep.length }
  }
  const pos = (list: Ordinate[]) => list.map((o) => o.v / k)
  for (let r = 1; r <= maxRows; r++) {
    const at = spreadLabels(pos(ords), ROW_GAP[r - 1], lo, hi)
    if (at && maxShift(pos(ords), at) <= MAX_SHIFT) return build(ords, r, at)
  }
  // Not all fit: add labels shallowest level first, coarse to fine, keeping each that still fits.
  const gap = ROW_GAP[maxRows - 1]
  let keep: Ordinate[] = []
  let keepAt: number[] = []
  for (const level of [...new Set(ords.map((o) => o.level))].sort((a, b) => a - b)) {
    const these = ords.filter((o) => o.level === level)
    for (const i of bisectionOrder(these.length)) {
      const o = these[i]
      let j = keep.length
      while (j > 0 && keep[j - 1].v > o.v) j--
      const next = [...keep.slice(0, j), o, ...keep.slice(j)]
      const at = spreadLabels(pos(next), gap, lo, hi)
      if (at && maxShift(pos(next), at) <= MAX_SHIFT) {
        keep = next
        keepAt = at
      }
    }
  }
  return build(keep, maxRows, keepAt)
}

const noteLines = (note: string | null, sw: number) => (note ? wrapText(note, sw + DIM_PAD, NOTE_FS) : [])

/** Height of the no-cut-order note under the drawing (and its bottom labels). */
const noteRoom = (input: DimInput, sw: number) =>
  input.note ? noteLines(input.note, sw).length * NOTE_LH + 1.5 : 0

/** Depth of a side's labels from the sheet edge: leader + rows of labels; 0 without labels. */
const ordDepth = (count: number, rows: number, rowSize: number) => (count > 0 ? ORD_GAP + rows * rowSize : 0)

/**
 * Margins around the sheet. Top and left also hold the overall width and
 * height dimensions; the bottom holds the no-cut-order note.
 */
function margins(depth: Record<Side, number>, input: DimInput, sw: number): Record<Side, number> {
  return {
    top: OVERALL + Math.max(DIM_PAD, depth.top),
    left: OVERALL + Math.max(DIM_PAD, depth.left),
    right: depth.right + DIM_PAD,
    bottom: depth.bottom + DIM_PAD + noteRoom(input, sw),
  }
}

/** Margins with one row of labels on every side that has any. */
function oneRowMargins(input: DimInput, sw: number): Record<Side, number> {
  const d = (s: Side) => ordDepth(input[s].length, 1, labelDepth(input[s]))
  return margins({ top: d('top'), bottom: d('bottom'), left: d('left'), right: d('right') }, input, sw)
}

/**
 * Ordinate rows for a sheet drawn at `scale` in a box of `bw` × `bh` mm:
 * each side gets as many rows as the box leaves room for (up to MAX_ROWS),
 * at least one; spare room goes to the top before the bottom, and to the
 * left before the right.
 */
function planDims(sheet: Sheet, input: DimInput, scale: number, bw: number, bh: number): Dims {
  const k = UNITS_PER_MM * scale
  const sw = sheet.w / k
  const sh = sheet.h / k
  const one = oneRowMargins(input, sw)
  const rowsFor = (room: number, rowSize: number) =>
    Math.max(1, Math.min(MAX_ROWS, 1 + Math.floor((room + 1e-9) / rowSize)))
  const extra = (a: AxisDims) => (a.labels.length > 0 ? (a.rows - 1) * a.rowSize : 0)
  // Left / right first: the top and bottom labels may reach into the left margin.
  const spareW = bw - sw - one.left - one.right
  const along = (room: number, side: Side, lo: number, hi: number) =>
    layoutAxis(input[side], k, lo, hi, rowsFor(room, labelDepth(input[side])))
  // Along the left / right: from just above the sheet (clear of the top labels) to its bottom.
  const left = along(spareW, 'left', -1, sh + DIM_PAD - 0.8)
  const right = along(spareW - extra(left), 'right', -1, sh + DIM_PAD - 0.8)
  const depthOf = (a: AxisDims) => ordDepth(a.labels.length, a.rows, a.rowSize)
  const leftM = OVERALL + Math.max(DIM_PAD, depthOf(left))
  // Along the top / bottom: from a little left of the sheet to its right edge (+ padding).
  const lo = -Math.min(10, leftM - 1)
  const spareH = bh - sh - one.top - one.bottom
  const top = along(spareH, 'top', lo, sw + DIM_PAD - 0.8)
  const bottom = along(spareH - extra(top), 'bottom', lo, sw + DIM_PAD - 0.8)
  const ax = { top, bottom, left, right }
  return {
    ax,
    m: margins(
      { top: depthOf(top), bottom: depthOf(bottom), left: depthOf(left), right: depthOf(right) },
      input,
      sw,
    ),
  }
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
  dims: Dims
  /** Size of the drawing with its dimensions, mm. */
  used: { w: number; h: number }
  /** The piece legend, or null when the sheet has no pieces. */
  legend: LegendBox | null
}

const contentBox = (page: { w: number; h: number }): Box => ({
  x: MARGIN,
  y: MARGIN + HEADER_H,
  w: page.w - 2 * MARGIN,
  h: page.h - 2 * MARGIN - HEADER_H - FOOTER_H,
})

/** Largest scale at which the sheet fits with one row of ordinate labels per side. */
function fitScale(sheet: Sheet, input: DimInput, bw: number, bh: number): number | null {
  const sw = sheet.w / UNITS_PER_MM
  const sh = sheet.h / UNITS_PER_MM
  for (const s of SCALES) {
    const m = oneRowMargins(input, sw / s)
    if (sw / s + m.left + m.right <= bw && sh / s + m.top + m.bottom <= bh) return s
  }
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

/** The drawing (and tables, if any) in content box `c`, ignoring the legend. */
function planDrawing(c: Box, sheet: Sheet, secs: Section[], input: DimInput): Plan {
  const sw = sheet.w / UNITS_PER_MM
  const sh = sheet.h / UNITS_PER_MM
  const plans: Plan[] = []
  const usedOf = (dims: Dims, s: number) => ({
    w: dims.m.left + sw / s + dims.m.right,
    h: dims.m.top + sh / s + dims.m.bottom,
  })

  // No tables: the drawing gets the whole content area, centred.
  if (secs.length === 0) {
    const s = fitScale(sheet, input, c.w, c.h) ?? SCALES[SCALES.length - 1]
    const dims = planDims(sheet, input, s, c.w, c.h)
    const used = usedOf(dims, s)
    return {
      scale: s,
      origin: {
        x: c.x + Math.max(0, (c.w - used.w) / 2) + dims.m.left,
        y: c.y + Math.max(0, (c.h - used.h) / 2) + dims.m.top,
      },
      tableBoxes: [],
      fits: true,
      drawArea: (sw / s) * (sh / s),
      dims,
      used,
      legend: null,
    }
  }

  // Tables beside the drawing.
  const bwBeside = c.w - TABLE_MIN_W - GAP
  const sBeside = fitScale(sheet, input, bwBeside, c.h)
  if (sBeside !== null) {
    const dims = planDims(sheet, input, sBeside, bwBeside, c.h)
    const used = usedOf(dims, sBeside)
    const tb: Box = { x: c.x + used.w + GAP, y: c.y, w: c.w - used.w - GAP, h: c.h }
    const boxes = columns(tb, TABLE_MIN_W)
    plans.push({
      scale: sBeside,
      origin: { x: c.x + dims.m.left, y: c.y + dims.m.top },
      tableBoxes: boxes,
      fits: tablesFit(secs, boxes),
      drawArea: (sw / sBeside) * (sh / sBeside),
      dims,
      used,
      legend: null,
    })
  }
  // Tables under the drawing.
  const bhUnder = c.h - TABLE_MIN_H - GAP
  const sUnder = fitScale(sheet, input, c.w, bhUnder)
  if (sUnder !== null) {
    const dims = planDims(sheet, input, sUnder, c.w, bhUnder)
    const used = usedOf(dims, sUnder)
    const tb: Box = { x: c.x, y: c.y + used.h + GAP, w: c.w, h: c.h - used.h - GAP }
    const boxes = columns(tb, TABLE_MIN_W)
    plans.push({
      scale: sUnder,
      origin: { x: c.x + (c.w - used.w) / 2 + dims.m.left, y: c.y + dims.m.top },
      tableBoxes: boxes,
      fits: tablesFit(secs, boxes),
      drawArea: (sw / sUnder) * (sh / sUnder),
      dims,
      used,
      legend: null,
    })
  }
  if (plans.length === 0) {
    // Nothing fits: smallest scale, tables on continuation pages.
    const s = SCALES[SCALES.length - 1]
    const dims = planDims(sheet, input, s, c.w, c.h)
    return {
      scale: s,
      origin: { x: c.x + dims.m.left, y: c.y + dims.m.top },
      tableBoxes: [],
      fits: false,
      drawArea: 0,
      dims,
      used: usedOf(dims, s),
      legend: null,
    }
  }
  plans.sort(comparePlans)
  return plans[0]
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)))

/**
 * Plan a page: the legend beside or under the drawing, whichever leaves the
 * drawing the larger scale (then room for tables); on a tie, beside on
 * landscape pages and under on portrait ones.
 */
function planPage(
  page: { w: number; h: number },
  sheet: Sheet,
  secs: Section[],
  input: DimInput,
  legend: LegendSpec | null,
): Plan {
  const c = contentBox(page)
  if (!legend) return planDrawing(c, sheet, secs, input)
  const options: Plan[] = []
  const R = legendBeside(legend, c.h)
  if (c.w - R.w - GAP > 20) {
    const p = planDrawing({ ...c, w: c.w - R.w - GAP }, sheet, secs, input)
    if (secs.length === 0) {
      // Centre drawing + legend together; the legend's top lines up with the sheet's.
      const x0 = c.x + Math.max(0, (c.w - p.used.w - GAP - R.w) / 2)
      p.origin = { x: x0 + p.dims.m.left, y: p.origin.y }
      p.legend = { ...R, x: x0 + p.used.w + GAP, y: clamp(p.origin.y, c.y, c.y + c.h - R.h) }
    } else p.legend = { ...R, x: c.x + c.w - R.w, y: c.y }
    options.push(p)
  }
  const B = legendUnder(legend, c.w)
  if (c.h - B.h - GAP > 20) {
    const p = planDrawing({ ...c, h: c.h - B.h - GAP }, sheet, secs, input)
    if (secs.length === 0) {
      // Centre drawing + legend together; the legend's left lines up with the sheet's.
      const y0 = c.y + Math.max(0, (c.h - p.used.h - GAP - B.h) / 2)
      p.origin = { x: p.origin.x, y: y0 + p.dims.m.top }
      p.legend = { ...B, x: clamp(p.origin.x, c.x, c.x + c.w - B.w), y: y0 + p.used.h + GAP }
    } else p.legend = { ...B, x: c.x, y: c.y + c.h - B.h }
    options.push(p)
  }
  if (options.length === 0) {
    // A page too small for any legend layout: draw it under the content anyway.
    const p = planDrawing(c, sheet, secs, input)
    p.legend = { ...B, x: c.x, y: c.y + c.h - B.h }
    return p
  }
  const prefer: LegendBox['side'] = page.w > page.h ? 'right' : 'below'
  options.sort(
    (a, b) => comparePlans(a, b) || Number(a.legend?.side !== prefer) - Number(b.legend?.side !== prefer),
  )
  return options[0]
}

/** Larger drawing scale first, then tables fitting on the page, then more table room. */
function comparePlans(a: Plan, b: Plan): number {
  if (a.scale !== b.scale) return a.scale - b.scale
  if (a.fits !== b.fits) return a.fits ? -1 : 1
  const room = (p: Plan) => p.tableBoxes.reduce((s, x) => s + x.w * x.h, 0)
  return room(b) - room(a)
}

/** Everything a sheet's pages are planned from. */
function prepare(sheet: Sheet, ctx: Omit<CuttingSheetContext, 'pageMm'>) {
  const cuts = sheetCuts(sheet, ctx.pieces, ctx.settings)
  return {
    cuts,
    secs: sections(sheet, ctx, cuts),
    input: dimInput(sheet, cuts, ctx.settings),
    legend: legendSpec(sheet, ctx.pieces),
  }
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
  const { secs, input, legend } = prepare(sheet, ctx)
  const land = paperMm(paper, 'landscape')
  const port = paperMm(paper, 'portrait')
  const pl = planPage(land, sheet, secs, input, legend)
  const pp = planPage(port, sheet, secs, input, legend)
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

function footer(page: { w: number; h: number }, ctx: CuttingSheetContext) {
  const lines = [
    ...(ctx.cutList
      ? [
          `Cut list: "From edge" is measured from the uncut sheet's left (V) or top (H) edge; "From panel" from the edge of the panel being cut (fence setting).`,
        ]
      : []),
    `Cut positions (mm): marks above and below the drawing are measured from the sheet's left edge, marks left and right of it from the top edge.`,
  ]
  // The last line sits where it always has; earlier lines stack above it.
  const y0 = page.h - MARGIN + 4 - (lines.length - 1) * 3
  return (
    '<g class="footer">' +
    lines.map((l, i) => text(MARGIN, y0 + i * 3, l, { size: 2.1, fill: '#333' })).join('') +
    '</g>'
  )
}

/** Every cut is drawn with the same line weight. */
const CUT_WIDTH = 0.35

/** Draw one cut segment. Switches on the cut type (partial cuts extension point). */
function drawCut(s: CutSegment, px: (v: Len) => number, py: (v: Len) => number): string {
  const x1 = px(s.x1)
  const y1 = py(s.y1)
  const x2 = px(s.x2)
  const y2 = py(s.y2)
  const w = CUT_WIDTH
  const attrs = `class="cut" data-order="${s.order}" data-level="${s.level}" data-type="${s.type}"`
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

/** Ordinate labels on one side of the sheet (see planDims). */
function drawOrdinates(
  side: Side,
  a: AxisDims,
  o: { x: number; y: number },
  sw: number,
  sh: number,
  k: number,
) {
  const out: string[] = []
  const lw = 0.15
  const fs = FS_ORD
  const cls = (l: AxisLabel) =>
    `class="ordinate ordinate-${side === 'top' || side === 'bottom' ? 'x' : 'y'} ordinate-${side}" data-mm="${mm(l.v)}" data-row="${l.row}"`
  for (const l of a.labels) {
    let body: string
    if (side === 'top' || side === 'bottom') {
      const x = o.x + l.v / k
      const lx = o.x + l.at
      // d = direction away from the sheet; e = the sheet edge.
      const d = side === 'top' ? -1 : 1
      const e = side === 'top' ? o.y : o.y + sh
      const base = e + d * (ORD_GAP + l.row * a.rowSize)
      body =
        line(x, e + d * 0.5, x, e + d * 2.2, lw) +
        line(x, e + d * 2.2, lx, e + d * 3.6, lw) +
        (l.row > 0 ? line(lx, e + d * 3.6, lx, base - d * 0.4, lw) : '') +
        // Read bottom to top on both sides, starting at the end nearer the sheet.
        text(lx + fs * 0.35, base, mm(l.v), {
          size: fs,
          rotate: -90,
          anchor: side === 'top' ? 'start' : 'end',
        })
    } else {
      const y = o.y + l.v / k
      const ly = o.y + l.at
      const d = side === 'left' ? -1 : 1
      const e = side === 'left' ? o.x : o.x + sw
      const edge = e + d * (ORD_GAP + l.row * a.rowSize)
      body =
        line(e + d * 0.5, y, e + d * 2.2, y, lw) +
        line(e + d * 2.2, y, e + d * 3.6, ly, lw) +
        (l.row > 0 ? line(e + d * 3.6, ly, edge - d * 0.4, ly, lw) : '') +
        text(edge, midBaseline(ly, fs), mm(l.v), { size: fs, anchor: side === 'left' ? 'end' : 'start' })
    }
    out.push(`<g ${cls(l)}>${body}</g>`)
  }
  return out.join('')
}

function drawing(sheet: Sheet, ctx: CuttingSheetContext, cuts: SheetCut[], plan: Plan, input: DimInput) {
  const { scale, origin: o, dims } = plan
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

  // Pieces: light fill and the letter only (the legend gives size, quantity and label).
  for (const p of sheet.placements) {
    const st = styles.get(p.pieceId)
    const letter = st?.letter ?? '?'
    const b = { x: px(p.x), y: py(p.y), w: p.w / k, h: p.h / k }
    const parts: string[] = [
      rect(b, `fill="${lighten(st?.color ?? '#cccccc', 0.55)}" stroke="#333" stroke-width="0.15"`),
    ]
    const cx = b.x + b.w / 2
    const cy = b.y + b.h / 2
    // Bold capitals: about 0.7 em wide and 0.72 em tall.
    const fs = Math.min(6, (b.w - 0.8) / (letter.length * 0.7), (b.h - 0.8) / 0.75)
    if (fs >= 1.2) {
      parts.push(text(cx, midBaseline(cy, fs), letter, { size: fs, anchor: 'middle', weight: 'bold' }))
    } else {
      // Too small for text: a leader to the letter.
      parts.push(line(cx, cy, cx + 3, cy - 3, 0.15))
      parts.push(text(cx + 3.3, cy - 3.2, letter, { size: 2, weight: 'bold' }))
    }
    out.push(
      `<g class="piece" data-uid="${esc(p.uid)}" data-letter="${esc(letter)}" data-size="${esc(size(p.w, p.h))}">${parts.join('')}</g>`,
    )
  }

  // Cuts: one line weight for all.
  for (const c of cuts) out.push(drawCut(c.segment, px, py))

  out.push(
    rect(
      { x: o.x, y: o.y, w: sw, h: sh },
      `id="${id}-outline" class="sheet-outline" fill="none" stroke="#000" stroke-width="0.5"`,
    ),
  )

  // Ordinate dimensions on the side of the sheet nearer each cut, always
  // measured from the sheet's left (V cuts) or top (H cuts) edge: every
  // position that fits, in up to 3 staggered rows per side (see planDims).
  // Without a cut tree: the piece edges instead.
  for (const side of SIDES) out.push(drawOrdinates(side, dims.ax[side], o, sw, sh, k))

  // Overall width (top) and height (left) with arrows.
  const dy = o.y - dims.m.top + 3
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
  const dx = o.x - dims.m.left + 3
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
  if (input.note) {
    const lines = noteLines(input.note, sw)
    const b = dims.ax.bottom
    const top = o.y + sh + ordDepth(b.labels.length, b.rows, b.rowSize) + DIM_PAD
    out.push(
      '<g class="no-tree-note">' +
        lines
          .map((l, i) => text(o.x, top + NOTE_FS + i * NOTE_LH, l, { size: NOTE_FS, weight: 'bold' }))
          .join('') +
        '</g>',
    )
  }
  out.push('</g>')
  return { body: out.join(''), defs }
}

// ---------------------------------------------------------------------------
// Public API

/**
 * All pages of one sheet's cutting sheet: the drawing page (with the piece
 * legend), then continuation pages when the tables (`cutList: true`) do not
 * fit (2+ columns on landscape paper).
 */
export function cuttingSheetPages(sheet: Sheet, ctx: CuttingSheetContext): string[] {
  const { cuts, secs, input, legend } = prepare(sheet, ctx)
  const page = ctx.pageMm
  const plan = planPage(page, sheet, secs, input, legend)
  const contBoxes = columns(contentBox(page), TABLE_MIN_W)
  const noRoom = plan.tableBoxes.length === 0 && secs.length > 0
  const frags = flowTables(secs, (i) => (i === 0 && !noRoom ? plan.tableBoxes : contBoxes))
  // No table room on the drawing page at all: the tables start on page 2.
  const tablePages = secs.length === 0 ? [''] : noRoom ? ['', ...frags] : frags
  const { body, defs } = drawing(sheet, ctx, cuts, plan, input)
  const legendSvg = legend && plan.legend ? drawLegend(legend, plan.legend) : ''
  const total = tablePages.length
  const pages: string[] = []
  for (let i = 0; i < total; i++) {
    const cont = total > 1 ? `   (page ${i + 1} of ${total}${i > 0 ? ', cut list continued' : ''})` : ''
    const tableFrag = tablePages[i]
    const content =
      header(page, ctx, sheet, plan.scale, cont) +
      (i === 0 ? body + legendSvg : '') +
      `<g class="tables">${tableFrag}</g>` +
      footer(page, ctx)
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
  const { secs, input, legend } = prepare(sheet, ctx)
  return planPage(ctx.pageMm, sheet, secs, input, legend).scale
}
