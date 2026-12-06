import { describe, expect, it } from 'vitest'
import { benchmark } from '../../tests/fixtures/jobs'
import { guillotinePacker } from '../solver/guillotine'
import { DEFAULT_SETTINGS } from '../types'
import { parseProject, serializeProject, type ProjectInput } from './project'

const layout = guillotinePacker.pack(benchmark.pieces, benchmark.stock, {
  ...benchmark.settings,
  sort: 'area',
})

const input: ProjectInput = {
  name: 'Kitchen',
  piecesText: '600x400x6\n300x300x12',
  stockText: '1220x2440x5',
  settings: { ...DEFAULT_SETTINGS, kerf: 45, edgeTrim: 100, thickness: 180 },
  rotationOverrides: { '600x400|': false },
  layout,
  solverLayout: layout,
}

const bad = (json: unknown) => {
  const r = parseProject(typeof json === 'string' ? json : JSON.stringify(json))
  expect(r.ok).toBe(false)
  return r.ok ? '' : r.error
}

const valid = () => JSON.parse(serializeProject(input)) as Record<string, unknown>

describe('project JSON', () => {
  it('round-trips', () => {
    const r = parseProject(serializeProject(input))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.project.version).toBe(1)
    expect(r.project.name).toBe('Kitchen')
    expect(r.project.piecesText).toBe(input.piecesText)
    expect(r.project.stockText).toBe(input.stockText)
    expect(r.project.settings).toEqual(input.settings)
    expect(r.project.rotationOverrides).toEqual(input.rotationOverrides)
    expect(r.project.layout).toEqual(layout)
    expect(r.project.solverLayout).toEqual(layout)
  })

  it('round-trips without layouts and fills missing settings with defaults', () => {
    const r = parseProject(serializeProject({ ...input, layout: null, solverLayout: undefined }))
    expect(r.ok && r.project.layout).toBeFalsy()
    const data = valid()
    data.settings = { kerf: 20 }
    delete data.rotationOverrides
    const r2 = parseProject(JSON.stringify(data))
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.project.settings).toEqual({ ...DEFAULT_SETTINGS, kerf: 20 })
      expect(r2.project.rotationOverrides).toEqual({})
    }
  })

  it('rejects garbage', () => {
    expect(bad('')).toMatch(/not valid JSON/)
    expect(bad('{"oops"')).toMatch(/not valid JSON/)
    expect(bad('[1,2]')).toMatch(/JSON object/)
    expect(bad('null')).toMatch(/JSON object/)
    expect(bad('42')).toMatch(/JSON object/)
    expect(bad({ app: 'other-app', version: 1 })).toMatch(/another app/)
  })

  it('rejects wrong versions', () => {
    expect(bad({ ...valid(), version: 2 })).toMatch(/newer version/)
    expect(bad({ ...valid(), version: 0 })).toMatch(/Unsupported/)
    expect(bad({ ...valid(), version: '1' })).toMatch(/must be a number/)
    const d = valid()
    delete d.version
    expect(bad(d)).toMatch(/"version" is missing/)
  })

  it('rejects missing or mistyped fields', () => {
    for (const k of ['piecesText', 'stockText', 'settings']) {
      const d = valid()
      delete d[k]
      expect(bad(d)).toContain(`"${k}" is missing`)
    }
    expect(bad({ ...valid(), piecesText: 5 })).toMatch(/piecesText/)
    expect(bad({ ...valid(), settings: 'x' })).toMatch(/settings/)
    expect(bad({ ...valid(), settings: { kerf: -1 } })).toMatch(/kerf/)
    expect(bad({ ...valid(), settings: { kerf: 2.5 } })).toMatch(/kerf/)
    expect(bad({ ...valid(), settings: { sheetPriority: 'random' } })).toMatch(/sheetPriority/)
    expect(bad({ ...valid(), settings: { thickness: 'thick' } })).toMatch(/thickness/)
    expect(bad({ ...valid(), settings: { minOffcut: { w: 'a' } } })).toMatch(/minOffcut/)
    expect(bad({ ...valid(), rotationOverrides: { a: 'yes' } })).toMatch(/Rotation override/)
  })

  it('rejects damaged layouts with a clear location', () => {
    const d = valid()
    const l = structuredClone(layout) as unknown as {
      sheets: { placements: { x: unknown }[]; cutTree: unknown }[]
    }
    l.sheets[0].placements[2].x = 'left'
    expect(bad({ ...d, layout: l })).toMatch(/sheet 1, piece 3: "x"/)
    const l2 = structuredClone(layout) as unknown as { sheets: { cutTree: { kind: string } }[] }
    l2.sheets[0].cutTree.kind = 'blob'
    expect(bad({ ...d, layout: l2 })).toMatch(/cut tree/)
    expect(bad({ ...d, layout: { sheets: 'none' } })).toMatch(/layout.sheets/)
    expect(bad({ ...d, layout: { ...layout, algorithm: 'magic' } })).toMatch(/algorithm/)
  })

  it('handles a very deep cut tree without crashing', () => {
    // Built as text: JSON.stringify would itself recurse this deep.
    const depth = 20000
    const leaf = '{"kind":"leaf","x":0,"y":0,"w":1,"h":1}'
    const tree =
      '{"kind":"split","x":0,"y":0,"w":10,"h":10,"dir":"h","at":1,"children":['.repeat(depth) +
      leaf +
      (',' + leaf + ']}').repeat(depth)
    const d = valid()
    const sheetJson = JSON.stringify({ ...layout.sheets[0], cutTree: null }).replace(
      '"cutTree":null',
      `"cutTree":${tree}`,
    )
    const layoutJson = JSON.stringify({ ...layout, sheets: [] }).replace(
      '"sheets":[]',
      `"sheets":[${sheetJson}]`,
    )
    const json = JSON.stringify({ ...d, layout: null }).replace('"layout":null', `"layout":${layoutJson}`)
    const r = parseProject(json)
    // Either it parses, or it fails with a message; it never throws.
    if (r.ok) expect(r.project.layout!.sheets[0].cutTree!.kind).toBe('split')
    else expect(r.error).toMatch(/project file/i)
  })
})
