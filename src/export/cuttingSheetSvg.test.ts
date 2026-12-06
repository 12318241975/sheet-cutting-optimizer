import { describe, expect, it } from 'vitest'
import { benchmark, piece, sheet as stockLine } from '../../tests/fixtures/jobs'
import { buildCutList } from '../cutTree'
import { pieceStyles } from '../pieceStyle'
import { guillotinePacker } from '../solver/guillotine'
import { stripPacker } from '../solver/strip'
import { DEFAULT_SETTINGS, type Layout, type Piece, type Settings, type Sheet } from '../types'
import { formatMm, mmToLen } from '../units'
import {
  choosePageMm,
  cuttingSheetPages,
  cuttingSheetSvg,
  SCALES,
  sheetCuts,
  type CuttingSheetContext,
} from './cuttingSheetSvg'
import { paperMm } from './svg'

const parse = (svg: string) => {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  expect(doc.querySelector('parsererror')).toBeNull()
  return doc
}

function solve(pieces: Piece[], settings: Settings, packer = stripPacker): Layout {
  return packer.pack(pieces, benchmark.stock, { ...settings, sort: 'area' })
}

function ctxFor(layout: Layout, pieces: Piece[], settings: Settings, i = 0): CuttingSheetContext {
  const base = {
    pieces,
    settings,
    projectName: 'Kitchen <units> & doors',
    date: '2026-12-05',
    sheetIndex: i,
    sheetCount: layout.sheets.length,
  }
  return { ...base, pageMm: choosePageMm(layout.sheets[i], base) }
}

const bench = solve(benchmark.pieces, benchmark.settings)
const trimSettings: Settings = { ...benchmark.settings, edgeTrim: mmToLen(10) }
const trimmed = solve(benchmark.pieces, trimSettings, guillotinePacker)

describe('cuttingSheetSvg', () => {
  it('is well-formed SVG sized in mm to the page', () => {
    const ctx = ctxFor(bench, benchmark.pieces, benchmark.settings)
    const doc = parse(cuttingSheetSvg(bench.sheets[0], ctx))
    const root = doc.documentElement
    expect(root.getAttribute('width')).toBe(`${ctx.pageMm.w}mm`)
    expect(root.getAttribute('height')).toBe(`${ctx.pageMm.h}mm`)
    expect(root.getAttribute('viewBox')).toBe(`0 0 ${ctx.pageMm.w} ${ctx.pageMm.h}`)
    expect([paperMm('A4', 'portrait'), paperMm('A4', 'landscape')]).toContainEqual(ctx.pageMm)
  })

  it('measures true: the sheet is drawn at sheet mm ÷ scale', () => {
    for (const layout of [bench, trimmed]) {
      const s = layout.sheets[0]
      const ctx = ctxFor(layout, benchmark.pieces, layout === bench ? benchmark.settings : trimSettings)
      const doc = parse(cuttingSheetSvg(s, ctx))
      const scale = Number(doc.querySelector('.drawing')!.getAttribute('data-scale'))
      expect(SCALES).toContain(scale)
      const outline = doc.querySelector('.sheet-outline')!
      expect(Number(outline.getAttribute('width'))).toBeCloseTo(s.w / 10 / scale, 3)
      expect(Number(outline.getAttribute('height'))).toBeCloseTo(s.h / 10 / scale, 3)
      // 1220 x 2440 on A4 is drawn at 1:20 (1:10 would be 244 mm tall).
      expect(scale).toBe(20)
      expect(Number(outline.getAttribute('width'))).toBeCloseTo(61, 3)
      // The scale bar also measures true.
      const bar = doc.querySelector('.scale-bar')!
      expect(Number(bar.getAttribute('data-drawn-mm'))).toBeCloseTo(
        Number(bar.getAttribute('data-real-mm')) / scale,
        3,
      )
      expect(doc.querySelector('.dim-width')!.getAttribute('data-mm')).toBe(formatMm(s.w))
      expect(doc.querySelector('.dim-height')!.getAttribute('data-mm')).toBe(formatMm(s.h))
      // The drawing stays on the page.
      const page = ctx.pageMm
      const x = Number(outline.getAttribute('x'))
      const y = Number(outline.getAttribute('y'))
      expect(x).toBeGreaterThan(0)
      expect(x + Number(outline.getAttribute('width'))).toBeLessThan(page.w)
      expect(y + Number(outline.getAttribute('height'))).toBeLessThan(page.h)
    }
  })

  it('numbers every cut in the drawing and the table, with matching distances', () => {
    for (const [layout, settings] of [
      [bench, benchmark.settings],
      [trimmed, trimSettings],
    ] as const) {
      layout.sheets.forEach((s, i) => {
        // The table may continue on a second page; the drawing is on the first.
        const pages = cuttingSheetPages(s, ctxFor(layout, benchmark.pieces, settings, i)).map(parse)
        const doc = pages[0]
        const segs = buildCutList(s.cutTree!)
        expect(segs.length).toBeGreaterThan(0)
        const drawn = [...doc.querySelectorAll('g.cut')]
        const numbers = [...doc.querySelectorAll('g.cut-number')]
        const rows = pages.flatMap((d) => [...d.querySelectorAll('g.cut-row')])
        expect(drawn).toHaveLength(segs.length)
        expect(numbers).toHaveLength(segs.length)
        expect(rows).toHaveLength(segs.length)
        for (const seg of segs) {
          const at = seg.dir === 'v' ? seg.x1 : seg.y1
          const line = doc.querySelector(`g.cut[data-order="${seg.order}"]`)!
          expect(line.getAttribute('data-level')).toBe(String(seg.level))
          const num = doc.querySelector(`g.cut-number[data-order="${seg.order}"]`)!
          expect(num.textContent).toBe(String(seg.order))
          const row = rows.find((r) => r.getAttribute('data-order') === String(seg.order))!
          expect(row.getAttribute('data-distance')).toBe(formatMm(at))
          const cells = [...row.querySelectorAll('text')].map((t) => t.textContent)
          expect(cells[0]).toBe(String(seg.order))
          expect(cells[1]).toBe(seg.dir === 'v' ? 'V' : 'H')
          expect(cells[2]).toBe(formatMm(at))
          // The drawn line sits at the same distance from the sheet edge.
          const scale = Number(doc.querySelector('.drawing')!.getAttribute('data-scale'))
          const outline = doc.querySelector('.sheet-outline')!
          const l = line.querySelector('line')!
          const pos =
            seg.dir === 'v'
              ? Number(l.getAttribute('x1')) - Number(outline.getAttribute('x'))
              : Number(l.getAttribute('y1')) - Number(outline.getAttribute('y'))
          expect(pos * scale).toBeCloseTo(at / 10, 1)
        }
      })
    }
  })

  it('draws level-1 cuts heavier than deeper cuts', () => {
    const s = bench.sheets[0]
    const doc = parse(cuttingSheetSvg(s, ctxFor(bench, benchmark.pieces, benchmark.settings)))
    const width = (level: number) =>
      [...doc.querySelectorAll(`g.cut[data-level="${level}"] line`)].map((l) =>
        Number(l.getAttribute('stroke-width')),
      )
    const w1 = width(1)
    const w2 = width(2)
    expect(w1.length).toBeGreaterThan(0)
    expect(w2.length).toBeGreaterThan(0)
    expect(Math.min(...w1)).toBeGreaterThan(Math.max(...w2))
  })

  it('labels pieces with the pieceStyles letters and a legend', () => {
    const s = bench.sheets[0]
    const doc = parse(cuttingSheetSvg(s, ctxFor(bench, benchmark.pieces, benchmark.settings)))
    const styles = pieceStyles(benchmark.pieces)
    const byUid = new Map(s.placements.map((p) => [p.uid, p]))
    const groups = [...doc.querySelectorAll('g.piece')]
    expect(groups).toHaveLength(s.placements.length)
    for (const g of groups) {
      const p = byUid.get(g.getAttribute('data-uid')!)!
      expect(g.getAttribute('data-letter')).toBe(styles.get(p.pieceId)!.letter)
      expect(g.getAttribute('data-size')).toBe(`${formatMm(p.w)} × ${formatMm(p.h)}`)
    }
    const legend = [...doc.querySelectorAll('g.legend-row')].map((r) => r.getAttribute('data-letter'))
    const expected = [...new Set(s.placements.map((p) => styles.get(p.pieceId)!.letter))].sort()
    expect(legend).toEqual(expected)
  })

  it('has the header fields', () => {
    const ctx = ctxFor(bench, benchmark.pieces, benchmark.settings)
    const svg = cuttingSheetSvg(bench.sheets[0], ctx)
    const doc = parse(svg)
    expect(doc.querySelector('.hdr-name')!.textContent).toBe('Kitchen <units> & doors')
    const info = doc.querySelector('.hdr-info')!.textContent!
    for (const s of [
      `Sheet 1 of ${bench.sheets.length}`,
      '1220 × 2440 mm',
      'Units: mm',
      'Kerf 3 mm',
      'Scale 1:20',
      '2026-12-05',
    ])
      expect(info).toContain(s)
    expect(info).not.toContain('Edge trim')
  })

  it('adds a trim note before cut 1 and measures fences from the trimmed edge', () => {
    const s = trimmed.sheets[0]
    const doc = parse(cuttingSheetSvg(s, ctxFor(trimmed, benchmark.pieces, trimSettings)))
    const note = doc.querySelector('.trim-note')!
    expect(note.textContent).toContain('Trim all four edges by 10 mm first')
    expect(note.textContent).toContain('1200 × 2420')
    // The note comes before the first cut row.
    const all = [...doc.querySelectorAll('.trim-note, .cut-row')]
    expect(all[0]).toBe(note)
    expect(doc.querySelector('.hdr-info')!.textContent).toContain('Edge trim 10 mm')
    const cuts = sheetCuts(s, benchmark.pieces, trimSettings)
    const first = cuts[0]
    expect(first.segment.level).toBe(1)
    expect(first.fromPanelEdge).toBe(first.distanceFromEdge - trimSettings.edgeTrim)
    // No trim note without trim.
    const plain = parse(cuttingSheetSvg(bench.sheets[0], ctxFor(bench, benchmark.pieces, benchmark.settings)))
    expect(plain.querySelector('.trim-note')).toBeNull()
  })

  it('describes released strips and pieces', () => {
    const cuts = sheetCuts(bench.sheets[0], benchmark.pieces, benchmark.settings)
    const all = cuts.flatMap((c) => c.results)
    expect(all.some((r) => /^strip \d+(\.\d)? × \d+/.test(r))).toBe(true)
    expect(all.some((r) => /^[A-Z]+ \d+ × \d+$/.test(r))).toBe(true)
    // Every placement is released by exactly one cut.
    const pieceResults = all.filter((r) => /^[A-Z]+ /.test(r))
    expect(pieceResults).toHaveLength(bench.sheets[0].placements.length)
  })

  it('handles a sheet without a cut tree', () => {
    const s: Sheet = { ...bench.sheets[0], cutTree: null }
    const doc = parse(cuttingSheetSvg(s, ctxFor(bench, benchmark.pieces, benchmark.settings)))
    expect(doc.documentElement.textContent).toContain('No guillotine cut order (partial cuts)')
    expect(doc.querySelectorAll('g.cut')).toHaveLength(0)
    expect(doc.querySelectorAll('g.piece')).toHaveLength(s.placements.length)
    expect(doc.querySelectorAll('.ordinate').length).toBeGreaterThan(0)
  })

  it('continues long cut lists on further pages', () => {
    const pieces = [piece('p1', 100, 60, 150), piece('p2', 50, 40, 40)]
    const settings = { ...DEFAULT_SETTINGS }
    const layout = stripPacker.pack(pieces, [stockLine('s1', 1220, 2440, null)], {
      ...settings,
      sort: 'area',
    })
    const s = layout.sheets[0]
    const segs = buildCutList(s.cutTree!)
    expect(segs.length).toBeGreaterThan(60)
    const pages = cuttingSheetPages(s, ctxFor(layout, pieces, settings))
    expect(pages.length).toBeGreaterThan(1)
    const orders = pages.flatMap((p) =>
      [...parse(p).querySelectorAll('g.cut-row')].map((r) => Number(r.getAttribute('data-order'))),
    )
    expect(orders).toEqual(segs.map((x) => x.order))
    // The drawing is only on the first page; continuation pages say so.
    expect(parse(pages[1]).querySelector('.drawing')).toBeNull()
    expect(parse(pages[1]).querySelector('.hdr-info')!.textContent).toContain('cut list continued')
    for (const p of pages) expect(parse(p).documentElement.getAttribute('width')).toMatch(/mm$/)
  })

  it('picks the orientation that draws the sheet largest', () => {
    const blank = (w: number, h: number): Sheet => ({
      id: 'x',
      stockId: 's',
      w: mmToLen(w),
      h: mmToLen(h),
      placements: [],
      cutTree: null,
    })
    const base = {
      pieces: [],
      settings: DEFAULT_SETTINGS,
      projectName: '',
      date: '',
      sheetIndex: 0,
      sheetCount: 1,
    }
    // 2000 x 900 fits 1:10 only on landscape A4; 900 x 1800 only on portrait.
    expect(choosePageMm(blank(2000, 900), base)).toEqual(paperMm('A4', 'landscape'))
    expect(choosePageMm(blank(900, 1800), base)).toEqual(paperMm('A4', 'portrait'))
    expect(choosePageMm(blank(3000, 1500), base, 'A3')).toEqual(paperMm('A3', 'landscape'))
  })
})
