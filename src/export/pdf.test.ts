import { beforeEach, describe, expect, it, vi } from 'vitest'
import { benchmark } from '../../tests/fixtures/jobs'
import { stripPacker } from '../solver/strip'
import { exportPages } from './pages'

const calls = vi.hoisted(() => ({
  ctor: [] as unknown[],
  addPage: [] as unknown[][],
  svg: [] as { el: Element; opts: unknown }[],
}))

vi.mock('jspdf', () => {
  class jsPDF {
    constructor(opts: unknown) {
      calls.ctor.push(opts)
    }
    addPage(...args: unknown[]) {
      calls.addPage.push(args)
      return this
    }
    setProperties() {
      return this
    }
    output() {
      return new Blob(['%PDF-mock'], { type: 'application/pdf' })
    }
  }
  return { jsPDF, default: jsPDF }
})

vi.mock('svg2pdf.js', () => ({
  svg2pdf: vi.fn(async (el: Element, doc: unknown, opts: unknown) => {
    calls.svg.push({ el, opts })
    return doc
  }),
}))

const layout = stripPacker.pack(benchmark.pieces, benchmark.stock, { ...benchmark.settings, sort: 'area' })
const ctx = { pieces: benchmark.pieces, settings: benchmark.settings, projectName: 'Job', date: '2026-12-05' }

describe('exportPdf', () => {
  beforeEach(() => {
    calls.ctor.length = 0
    calls.addPage.length = 0
    calls.svg.length = 0
  })

  it('creates one PDF page per SVG page, sized in mm to match', async () => {
    const { exportPdf } = await import('./pdf')
    const pages = exportPages(layout, ctx)
    const blob = await exportPdf(layout, ctx)
    expect(blob.type).toBe('application/pdf')
    expect(calls.ctor).toEqual([
      {
        unit: 'mm',
        format: [pages[0].wMm, pages[0].hMm],
        orientation: pages[0].wMm > pages[0].hMm ? 'landscape' : 'portrait',
        compress: true,
      },
    ])
    expect(calls.addPage).toEqual(
      pages.slice(1).map((p) => [[p.wMm, p.hMm], p.wMm > p.hMm ? 'landscape' : 'portrait']),
    )
    expect(calls.svg).toHaveLength(pages.length)
    calls.svg.forEach(({ el, opts }, i) => {
      expect(opts).toEqual({ x: 0, y: 0, width: pages[i].wMm, height: pages[i].hMm })
      expect(el.getAttribute('width')).toBe(`${pages[i].wMm}mm`)
      expect(el.getAttribute('viewBox')).toBe(`0 0 ${pages[i].wMm} ${pages[i].hMm}`)
    })
    // No summary page by default: one page per sheet.
    expect(pages[0].name).toBe('sheet-1')
    expect(pages.some((p) => p.name === 'summary')).toBe(false)
    expect(pages.filter((p) => /^sheet-\d+$/.test(p.name))).toHaveLength(layout.sheets.length)
    // The off-screen host is removed again.
    expect(document.body.children).toHaveLength(0)
  })

  it('still exports the summary page when asked for', async () => {
    const { exportPdf } = await import('./pdf')
    await exportPdf(layout, ctx, { summary: true, sheets: false })
    expect(calls.svg).toHaveLength(1)
    expect(calls.ctor).toEqual([expect.objectContaining({ format: [210, 297], orientation: 'portrait' })])
  })
})

describe('png helpers', () => {
  it('sizes pages at 300 dpi', async () => {
    const { mmToPx } = await import('./png')
    expect(mmToPx(297, 300)).toBe(3508)
    expect(mmToPx(210, 300)).toBe(2480)
  })
})

describe('fileStem', () => {
  it('makes safe file names', async () => {
    const { fileStem } = await import('./pages')
    expect(fileStem('  Kitchen / units: v2 ')).toBe('Kitchen-units-v2')
    expect(fileStem('')).toBe('cutting-plan')
  })
})
