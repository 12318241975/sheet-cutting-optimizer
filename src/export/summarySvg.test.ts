import { describe, expect, it } from 'vitest'
import { benchmark, piece, sheet } from '../../tests/fixtures/jobs'
import { stripPacker } from '../solver/strip'
import { mmToLen } from '../units'
import { summarySvg } from './summarySvg'

const parse = (svg: string) => {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  expect(doc.querySelector('parsererror')).toBeNull()
  return doc
}

describe('summarySvg', () => {
  const layout = stripPacker.pack(benchmark.pieces, benchmark.stock, { ...benchmark.settings, sort: 'area' })

  it('lists totals, pieces and sheets on an A4 portrait page', () => {
    const doc = parse(
      summarySvg(layout, {
        pieces: benchmark.pieces,
        settings: benchmark.settings,
        projectName: 'Job',
        date: '2026-12-05',
      }),
    )
    expect(doc.documentElement.getAttribute('width')).toBe('210mm')
    expect(doc.documentElement.getAttribute('height')).toBe('297mm')
    const txt = doc.documentElement.textContent!
    expect(txt).toContain('Overall utilization')
    expect(txt).toContain('Total cuts')
    expect(doc.querySelectorAll('.piece-row')).toHaveLength(benchmark.pieces.length)
    expect(doc.querySelectorAll('.sheet-row')).toHaveLength(layout.sheets.length)
    expect(doc.querySelectorAll('.stock-row')).toHaveLength(1)
    expect(txt).toContain('None: every piece is placed.')
    expect(txt).not.toContain('Volume')
  })

  it('shows unplaced pieces and volume when a thickness is set', () => {
    const pieces = [piece('p1', 600, 400, 2, 'door'), piece('p2', 3000, 1500, 1, 'too big')]
    const settings = { ...benchmark.settings, thickness: mmToLen(18) }
    const l = stripPacker.pack(pieces, [sheet('s1', 1220, 2440, null)], { ...settings, sort: 'area' })
    expect(l.unplaced).toHaveLength(1)
    const doc = parse(summarySvg(l, { pieces, settings, projectName: '', date: '2026-12-05' }))
    const rows = [...doc.querySelectorAll('.unplaced-row')]
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('3000 × 1500')
    expect(rows[0].textContent).toContain('too big')
    expect(doc.documentElement.textContent).toContain('Volume of sheets used')
    // 1 sheet of 1220 x 2440 x 18 mm = 0.0536 m³
    expect(doc.documentElement.textContent).toContain('0.0536 m³')
  })

  it('stays on one page with many piece sizes', () => {
    const pieces = Array.from({ length: 150 }, (_, i) => piece(`p${i + 1}`, 50 + i, 40 + i, 1))
    const l = stripPacker.pack(pieces, [sheet('s1', 1220, 2440, null)], {
      ...benchmark.settings,
      sort: 'area',
    })
    const svg = summarySvg(l, { pieces, settings: benchmark.settings, projectName: 'Big', date: '' })
    const doc = parse(svg)
    expect(doc.documentElement.textContent).toMatch(/and \d+ more/)
    // Every text baseline is on the page.
    for (const t of doc.querySelectorAll('text')) expect(Number(t.getAttribute('y'))).toBeLessThan(297)
  })
})
