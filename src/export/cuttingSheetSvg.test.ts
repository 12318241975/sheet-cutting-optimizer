import { describe, expect, it } from 'vitest'
import { benchmark, piece, sheet as stockLine } from '../../tests/fixtures/jobs'
import { buildCutList, sheetSegments } from '../cutTree'
import { pl, singleSheetJob } from '../cutTree/testing'
import { validateLayout } from '../../tests/validator'
import { pieceStyles } from '../pieceStyle'
import { guillotinePacker } from '../solver/guillotine'
import { stripPacker } from '../solver/strip'
import {
  DEFAULT_SETTINGS,
  type CutSegment,
  type Layout,
  type Piece,
  type Settings,
  type Sheet,
} from '../types'
import { formatMm, mmToLen } from '../units'
import {
  choosePageMm,
  cuttingSheetPages,
  cuttingSheetSvg,
  SCALES,
  sheetCuts,
  type CuttingSheetContext,
} from './cuttingSheetSvg'
import { MARGIN, paperMm } from './svg'

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
  label: string
}

/** Rough ink box of a dimension text: Helvetica digits, 0.56 em wide, 0.72 em tall, no descenders. */
function textBox(t: Element): Box {
  const x = Number(t.getAttribute('x'))
  const y = Number(t.getAttribute('y'))
  const fs = Number(t.getAttribute('font-size'))
  const s = t.textContent!
  const w = s.length * fs * 0.56
  const anchor = t.getAttribute('text-anchor') ?? 'start'
  const a0 = anchor === 'start' ? 0 : anchor === 'middle' ? -w / 2 : -w
  const rot = /rotate\((-?[\d.]+)/.exec(t.getAttribute('transform') ?? '')
  // Along the baseline: [a0, a0 + w]; across it: [-0.72 fs, 0].
  if (rot && Number(rot[1]) === -90) return { x0: x - 0.72 * fs, x1: x, y0: y - a0 - w, y1: y - a0, label: s }
  expect(rot).toBeNull()
  return { x0: x + a0, x1: x + a0 + w, y0: y - 0.72 * fs, y1: y, label: s }
}

/** Every dimension label is on the printable part of the page and no two overlap. */
function expectDimensionLabelsReadable(doc: Document, page: { w: number; h: number }) {
  const boxes = [...doc.querySelectorAll('.ordinate text, .dim text')].map(textBox)
  for (const b of boxes) {
    expect(b.x0, b.label).toBeGreaterThanOrEqual(MARGIN)
    expect(b.x1, b.label).toBeLessThanOrEqual(page.w - MARGIN)
    expect(b.y0, b.label).toBeGreaterThanOrEqual(MARGIN)
    expect(b.y1, b.label).toBeLessThanOrEqual(page.h - MARGIN)
  }
  const eps = 0.01
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const overlap = a.x0 < b.x1 - eps && b.x0 < a.x1 - eps && a.y0 < b.y1 - eps && b.y0 < a.y1 - eps
      expect(overlap, `${a.label} overlaps ${b.label}`).toBe(false)
    }
  return boxes
}

const parse = (svg: string) => {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  expect(doc.querySelector('parsererror')).toBeNull()
  return doc
}

/** The side a cut's position mark belongs on: the sheet edge nearer the cut segment. */
function sideOf(s: Sheet, g: CutSegment): 'top' | 'bottom' | 'left' | 'right' {
  return g.dir === 'v'
    ? Math.min(g.y1, g.y2) <= s.h - Math.max(g.y1, g.y2)
      ? 'top'
      : 'bottom'
    : Math.min(g.x1, g.x2) <= s.w - Math.max(g.x1, g.x2)
      ? 'left'
      : 'right'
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
    cutList: true,
  }
  return { ...base, pageMm: choosePageMm(layout.sheets[i], base) }
}

const bench = solve(benchmark.pieces, benchmark.settings)
const trimSettings: Settings = { ...benchmark.settings, edgeTrim: mmToLen(10) }
const trimmed = solve(benchmark.pieces, trimSettings, guillotinePacker)

describe('cuttingSheetSvg', () => {
  it('by default draws only the diagram and its piece legend, with no cut numbers', () => {
    const base = { ...ctxFor(bench, benchmark.pieces, benchmark.settings), cutList: false }
    const ctx = { ...base, pageMm: choosePageMm(bench.sheets[0], base) }
    const pages = cuttingSheetPages(bench.sheets[0], ctx)
    expect(pages).toHaveLength(1)
    const doc = parse(pages[0])
    expect(doc.querySelector('.tables')!.children).toHaveLength(0)
    expect(doc.querySelectorAll('.cut-number')).toHaveLength(0)
    expect(doc.querySelectorAll('g.cut').length).toBeGreaterThan(0)
    expect(doc.querySelectorAll('.legend g.legend-row').length).toBeGreaterThan(0)
    // Pieces show only their letter.
    for (const g of doc.querySelectorAll('g.piece'))
      expect([...g.querySelectorAll('text')].map((t) => t.textContent)).toEqual([
        g.getAttribute('data-letter'),
      ])
  })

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

  it('draws every cut (unnumbered) and lists it in the table, with matching distances', () => {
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
        const rows = pages.flatMap((d) => [...d.querySelectorAll('g.cut-row')])
        expect(drawn).toHaveLength(segs.length)
        expect(doc.querySelectorAll('g.cut-number')).toHaveLength(0)
        expect(rows).toHaveLength(segs.length)
        for (const seg of segs) {
          const at = seg.dir === 'v' ? seg.x1 : seg.y1
          const line = doc.querySelector(`g.cut[data-order="${seg.order}"]`)!
          expect(line.getAttribute('data-level')).toBe(String(seg.level))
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

  it('draws every cut with the same line weight', () => {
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
    expect(new Set([...w1, ...w2]).size).toBe(1)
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
    // Each row: letter, size of the piece, how many are on this sheet.
    for (const p of benchmark.pieces) {
      const letter = styles.get(p.id)!.letter
      const row = doc.querySelector(`g.legend-row[data-letter="${letter}"]`)
      const qty = s.placements.filter((x) => x.pieceId === p.id).length
      if (qty === 0) {
        expect(row).toBeNull()
        continue
      }
      const cells = [...row!.querySelectorAll('text')].map((t) => t.textContent)
      expect(cells.slice(0, 3)).toEqual([letter, `${formatMm(p.w)} × ${formatMm(p.h)}`, String(qty)])
    }
    // The footer states the one measuring convention.
    expect(doc.querySelector('.footer')!.textContent).toContain(
      "measured from the sheet's left edge, marks left and right of it from the top edge",
    )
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
    // Partial cuts are off: say plainly that this sheet needs them.
    const noteText = (d: Document) =>
      [...d.querySelectorAll('.no-tree-note text')].map((t) => t.textContent).join(' ')
    const note = noteText(doc)
    expect(note).toMatch(/can't be cut with straight full-length cuts/)
    expect(note).toMatch(/needs partial cuts/)
    expect(doc.documentElement.textContent).not.toContain('No guillotine cut order')
    // With partial cuts on, a sheet that needs no partial cut gets no note.
    const partial = { ...benchmark.settings, partialCuts: 'stop' as const }
    const doc2 = parse(cuttingSheetSvg(s, ctxFor(bench, benchmark.pieces, partial)))
    expect(noteText(doc2)).not.toContain('requires')
    expect(doc.querySelectorAll('g.cut')).toHaveLength(0)
    expect(doc.querySelectorAll('g.piece')).toHaveLength(s.placements.length)
    expect(doc.querySelectorAll('.ordinate').length).toBeGreaterThan(0)
  })

  it('draws the partial cuts of a pinwheel sheet, matching the counts', () => {
    // Four pieces around a hole: needs one stop cut (see src/cutTree/segments.test.ts).
    const job = singleSheetJob(
      10000,
      10000,
      [
        pl(0, 0, 0, 6000, 4000),
        pl(1, 6300, 0, 3700, 6000),
        pl(2, 4000, 6300, 6000, 3700),
        pl(3, 0, 4300, 3700, 5700),
      ],
      null,
      { kerf: 30, edgeTrim: 0, partialCuts: 'stop' },
    )
    expect(validateLayout(job.layout, job.pieces, job.stock, job.settings)).toEqual([])
    const s = job.layout.sheets[0]
    const info = sheetSegments(s, job.settings)
    expect(info).toMatchObject({ stop: 1, plunge: 0 })
    const doc = parse(cuttingSheetSvg(s, ctxFor(job.layout, job.pieces, job.settings)))
    const drawn = [...doc.querySelectorAll('g.cut')]
    expect(drawn).toHaveLength(info.segments.length)
    expect(doc.querySelectorAll('g.cut[data-type="stop"]')).toHaveLength(info.stop)
    expect(doc.querySelectorAll('g.cut[data-type="plunge"]')).toHaveLength(info.plunge)
    expect(doc.querySelectorAll('g.cut[data-type="full"]')).toHaveLength(info.segments.length - info.stop)
    // The stop cut is dashed with a tick: two lines.
    expect(doc.querySelector('g.cut[data-type="stop"]')!.querySelectorAll('line')).toHaveLength(2)
    expect(doc.querySelector('g.cut[data-type="stop"] line')!.getAttribute('stroke-dasharray')).toBe('2,1')
    // Every cut position is marked on its side, and so is where the stop cut stops.
    const marks = (side: string) =>
      [...doc.querySelectorAll(`.ordinate-${side}`)].map((g) => g.getAttribute('data-mm'))
    for (const g of info.segments)
      expect(marks(sideOf(s, g))).toContain(formatMm(g.dir === 'v' ? g.x1 : g.y1))
    const stop = info.segments.find((g) => g.type === 'stop')!
    expect(stop).toMatchObject({ dir: 'h', x2: 3700 })
    expect([...marks('top'), ...marks('bottom')]).toContain(formatMm(stop.x2))
    // The note names the partial cuts needed.
    const note = [...doc.querySelectorAll('.no-tree-note text')].map((t) => t.textContent).join(' ')
    expect(note).toContain('This sheet requires stop cuts.')
    // The cut list (on whichever page) has a Type column with the same types.
    const types = cuttingSheetPages(s, ctxFor(job.layout, job.pieces, job.settings))
      .flatMap((pg) => [...parse(pg).querySelectorAll('.cut-row')])
      .map((r) => r.getAttribute('data-type'))
    expect(types).toHaveLength(info.segments.length)
    expect(types.filter((t) => t === 'stop')).toHaveLength(info.stop)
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

  describe('dimension labels', () => {
    const narrow = [piece('p1', 20, 2000, 55)]
    const oneSheet = [stockLine('s1', 1220, 2440, 1)]
    const narrowLayouts = [stripPacker, guillotinePacker].map((pk) =>
      pk.pack(narrow, oneSheet, { ...DEFAULT_SETTINGS, sort: 'area' }),
    )

    it('stay on the page and apart for 53 narrow strips', () => {
      for (const layout of narrowLayouts) {
        const s = layout.sheets[0]
        const ctx = ctxFor(layout, narrow, DEFAULT_SETTINGS)
        const doc = parse(cuttingSheetSvg(s, ctx))
        expect(doc.querySelector('.drawing')!.getAttribute('data-scale')).toBe('20')
        const xs = doc.querySelectorAll('.ordinate-x')
        expect(xs.length).toBeGreaterThan(50)
        expectDimensionLabelsReadable(doc, ctx.pageMm)
      }
    })

    it('stay on the page and apart for the benchmark and with edge trim', () => {
      for (const [layout, settings] of [
        [bench, benchmark.settings],
        [trimmed, trimSettings],
      ] as const)
        layout.sheets.forEach((s, i) => {
          const ctx = ctxFor(layout, benchmark.pieces, settings, i)
          expectDimensionLabelsReadable(parse(cuttingSheetSvg(s, ctx)), ctx.pageMm)
        })
    })

    it('drop deeper labels first when even three rows are not enough', () => {
      const tiny = [piece('p1', 8, 300, 600)]
      const layout = guillotinePacker.pack(tiny, oneSheet, { ...DEFAULT_SETTINGS, sort: 'area' })
      const s = layout.sheets[0]
      const ctx = ctxFor(layout, tiny, DEFAULT_SETTINGS)
      const doc = parse(cuttingSheetSvg(s, ctx))
      expectDimensionLabelsReadable(doc, ctx.pageMm)
      const cuts = sheetCuts(s, tiny, DEFAULT_SETTINGS)
      let dropped = 0
      // Each side lays out (and drops) its own labels.
      for (const side of ['top', 'bottom', 'left', 'right'] as const) {
        const level = new Map<string, number>()
        for (const c of cuts.filter((x) => sideOf(s, x.segment) === side)) {
          const k = formatMm(c.distanceFromEdge)
          level.set(k, Math.min(level.get(k) ?? Infinity, c.segment.level))
        }
        const shown = [...doc.querySelectorAll(`.ordinate-${side}`)].map((g) => g.getAttribute('data-mm')!)
        if (level.size === 0) {
          expect(shown).toEqual([])
          continue
        }
        expect(shown.length).toBeGreaterThan(0)
        // Every shown label is a real cut position.
        for (const v of shown) expect(level.has(v)).toBe(true)
        const left = [...level.keys()].filter((v) => !shown.includes(v))
        dropped += left.length
        // Deeper levels go first.
        if (left.length > 0)
          expect(Math.max(...shown.map((v) => level.get(v)!))).toBeLessThanOrEqual(
            Math.min(...left.map((v) => level.get(v)!)),
          )
      }
      expect(dropped).toBeGreaterThan(0)
      // The cut list still lists every cut.
      const rows = cuttingSheetPages(s, ctx).flatMap((p) => [...parse(p).querySelectorAll('g.cut-row')])
      expect(rows).toHaveLength(cuts.length)
    })

    it('measure every cut position from the sheet edge when there is room (deeper levels too)', () => {
      const s = bench.sheets[0]
      const cuts = sheetCuts(s, benchmark.pieces, benchmark.settings)
      expect(cuts.some((c) => c.segment.level >= 3)).toBe(true)
      const doc = parse(cuttingSheetSvg(s, ctxFor(bench, benchmark.pieces, benchmark.settings)))
      for (const dir of ['v', 'h'] as const) {
        const want = new Set(
          cuts.filter((c) => c.segment.dir === dir).map((c) => formatMm(c.distanceFromEdge)),
        )
        const got = new Set(
          [...doc.querySelectorAll(`.ordinate-${dir === 'v' ? 'x' : 'y'}`)].map((g) =>
            g.getAttribute('data-mm'),
          ),
        )
        expect(got).toEqual(want)
      }
    })

    it('mark each cut position on the side of the sheet nearer the cut', () => {
      for (const [layout, settings] of [
        [bench, benchmark.settings],
        [trimmed, trimSettings],
      ] as const)
        layout.sheets.forEach((s, i) => {
          const doc = parse(cuttingSheetSvg(s, ctxFor(layout, benchmark.pieces, settings, i)))
          const cuts = sheetCuts(s, benchmark.pieces, settings)
          for (const side of ['top', 'bottom', 'left', 'right'] as const) {
            const want = new Set(
              cuts.filter((c) => sideOf(s, c.segment) === side).map((c) => formatMm(c.distanceFromEdge)),
            )
            const got = [...doc.querySelectorAll(`.ordinate-${side}`)].map((g) => g.getAttribute('data-mm')!)
            for (const v of got) expect(want.has(v), `${side} ${v}`).toBe(true)
          }
        })
    })

    it('put marks on the bottom and right for a piece in the bottom-right corner (measured from left / top)', () => {
      const base = bench.sheets[0]
      const p0 = base.placements[0]
      const s: Sheet = {
        ...base,
        cutTree: null,
        placements: [{ ...p0, x: base.w - p0.w, y: base.h - p0.h }],
      }
      const ctx = ctxFor(bench, benchmark.pieces, benchmark.settings)
      const doc = parse(cuttingSheetSvg(s, ctx))
      const at = (side: string) =>
        [...doc.querySelectorAll(`.ordinate-${side}`)].map((g) => g.getAttribute('data-mm'))
      expect(at('top')).toEqual([])
      expect(at('left')).toEqual([])
      expect(at('bottom')).toEqual([formatMm(base.w - p0.w)])
      expect(at('right')).toEqual([formatMm(base.h - p0.h)])
      expectDimensionLabelsReadable(doc, ctx.pageMm)
    })
  })
})
