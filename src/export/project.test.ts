import { describe, expect, it } from 'vitest'
import { benchmark } from '../../tests/fixtures/jobs'
import { guillotinePacker } from '../solver/guillotine'
import { DEFAULT_SETTINGS, type Layout } from '../types'
import { checkProjectLayout, parseProject, serializeProject, type ProjectInput } from './project'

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
    // Stored cut trees are discarded on load: the app rebuilds them.
    const noTrees = { ...layout, sheets: layout.sheets.map((s) => ({ ...s, cutTree: null })) }
    expect(r.project.layout).toEqual(noTrees)
    expect(r.project.solverLayout).toEqual(noTrees)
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
    // The stored tree is never trusted: it is dropped, so nothing recurses into it later.
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.project.layout!.sheets[0].cutTree).toBeNull()
  })

  it('ignores a damaged stored cut tree', () => {
    const l = structuredClone(layout) as unknown as { sheets: { cutTree: unknown }[] }
    l.sheets[0].cutTree = { kind: 'blob' }
    l.sheets[1].cutTree = 'garbage'
    const r = parseProject(JSON.stringify({ ...valid(), layout: l }))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.project.layout!.sheets.every((s) => s.cutTree === null)).toBe(true)
  })

  it('rejects settings outside the Settings panel ranges', () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ kerf: 1001 }, /kerf.*0.*100 mm/],
      [{ kerf: -1 }, /kerf/],
      [{ edgeTrim: 10001 }, /edgeTrim.*1000 mm/],
      [{ edgeTrim: 1.5 }, /edgeTrim/],
      [{ thickness: 0 }, /thickness/],
      [{ thickness: 10001 }, /thickness.*1000 mm/],
      [{ thickness: 12.5 }, /thickness/],
      [{ minStopCut: 0 }, /minStopCut/],
      [{ minStopCut: 100001 }, /minStopCut/],
      [{ minOffcut: { w: -1 } }, /minOffcut/],
      [{ minOffcut: { h: 100001 } }, /minOffcut/],
      [{ minOffcut: { w: 2.5 } }, /minOffcut/],
      [{ weights: { utilization: -0.5 } }, /weights.*utilization/],
      [{ weights: { cutCount: 101 } }, /weights.*cutCount/],
      [{ improveMs: 60001 }, /improveMs/],
      [{ improveMs: 10.5 }, /improveMs/],
      [{ improveMs: -1 }, /improveMs/],
      [{ optionsShown: 0 }, /optionsShown/],
      [{ optionsShown: 7 }, /optionsShown/],
      [{ optionsShown: 2.5 }, /optionsShown/],
      [{ partialCuts: 'sometimes' }, /partialCuts/],
      [{ sort: 'random' }, /sort/],
      [{ allowRotation: 'yes' }, /allowRotation/],
    ]
    for (const [settings, re] of cases)
      expect(bad({ ...valid(), settings }), JSON.stringify(settings)).toMatch(re)
    // Edges of the ranges are fine.
    const edges = {
      kerf: 1000,
      edgeTrim: 10000,
      thickness: 10000,
      minStopCut: 100000,
      minOffcut: { w: 0, h: 100000 },
      weights: { ...DEFAULT_SETTINGS.weights, utilization: 100, cutCount: 0 },
      improveMs: 60000,
      optionsShown: 6,
    }
    const r = parseProject(JSON.stringify({ ...valid(), settings: edges }))
    expect(r.ok).toBe(true)
    expect(
      parseProject(
        JSON.stringify({ ...valid(), settings: { thickness: null, optionsShown: 1, improveMs: 0 } }),
      ).ok,
    ).toBe(true)
  })

  it('rejects sheets larger than the parser accepts', () => {
    const l = structuredClone(layout)
    l.sheets[0].w = 100001
    expect(bad({ ...valid(), layout: l })).toMatch(/sheet 1.*"w".*10000 mm/)
  })

  it('still ignores __proto__ keys', () => {
    const json =
      '{"app":"sheet-cutting-optimizer","version":1,"piecesText":"","stockText":"",' +
      '"settings":{"__proto__":{"polluted":true},"kerf":20,"minOffcut":{"__proto__":{"polluted":true},"w":10}},' +
      '"rotationOverrides":{"__proto__":true,"a|":false}}'
    const r = parseProject(json)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.project.settings.kerf).toBe(20)
    expect(r.project.settings.minOffcut.w).toBe(10)
    expect(Object.keys(r.project.settings)).not.toContain('__proto__')
    expect(Object.keys(r.project.settings.minOffcut)).not.toContain('__proto__')
    expect(Object.getPrototypeOf(r.project.settings)).toBe(Object.prototype)
    expect(r.project.rotationOverrides).toEqual({ 'a|': false })
    expect(Object.getPrototypeOf(r.project.rotationOverrides)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('checkProjectLayout', () => {
  const pieces = benchmark.pieces
  const stock = benchmark.stock
  const clone = (): Layout => structuredClone(layout)
  const check = (l: Layout) => checkProjectLayout(l, pieces, stock)

  it('accepts the layout of the job it was solved for', () => {
    expect(check(layout)).toBeNull()
    expect(check({ ...clone(), unplaced: [{ uid: 'p1#5', pieceId: 'p1' }] })).toMatch(/p1#5/)
  })

  it('rejects unknown piece ids', () => {
    const l = clone()
    l.sheets[0].placements[0].pieceId = 'zz'
    l.sheets[0].placements[0].uid = 'zz#0'
    expect(check(l)).toMatch(/unknown piece "zz"/)
    const l2 = clone()
    l2.unplaced.push({ uid: 'q#0', pieceId: 'q' })
    expect(check(l2)).toMatch(/unknown piece "q"/)
  })

  it('rejects duplicated uids, across sheets and unplaced', () => {
    const l = clone()
    const p = l.sheets[0].placements[0]
    l.sheets[1].placements.push({ ...p })
    expect(check(l)).toMatch(new RegExp(`"${p.uid}".*more than once`))
    const l2 = clone()
    l2.unplaced.push({ uid: p.uid, pieceId: p.pieceId })
    expect(check(l2)).toMatch(/more than once/)
  })

  it('rejects malformed or out-of-range uids', () => {
    const l = clone()
    const p = l.sheets[0].placements[0]
    p.uid = `${p.pieceId}-x`
    expect(check(l)).toMatch(/not a valid piece id/)
    const qty = pieces.find((x) => x.id === p.pieceId)!.quantity
    p.uid = `${p.pieceId}#${qty}`
    expect(check(l)).toMatch(/not a valid piece id/)
    p.uid = `${p.pieceId}#01`
    expect(check(l)).toMatch(/not a valid piece id/)
    const q = l.sheets[0].placements[1]
    p.uid = `${q.pieceId === p.pieceId ? 'p9' : q.pieceId}#0`
    expect(check(l)).toMatch(/not a valid piece id|unknown/)
  })

  it('rejects more instances than the quantity', () => {
    // Fewer pieces in the job than the layout uses.
    const fewer = pieces.map((p) => (p.id === 'p1' ? { ...p, quantity: 2 } : p))
    expect(checkProjectLayout(layout, fewer, stock)).toMatch(/p1/)
  })

  it('rejects unknown stock and sheet sizes that differ from the stock', () => {
    const l = clone()
    l.sheets[0].stockId = 'nope'
    expect(check(l)).toMatch(/unknown sheet stock "nope"/)
    const l2 = clone()
    l2.sheets[0].w += 10
    expect(check(l2)).toMatch(/sheet 1.*size/i)
    const one = [{ ...stock[0], quantity: 1 }]
    expect(checkProjectLayout(layout, pieces, one)).toMatch(/more sheets/)
  })

  it('rejects placements whose size does not match the piece', () => {
    const l = clone()
    const p = l.sheets[0].placements[0]
    p.w += 10
    expect(check(l)).toMatch(/size/)
    // Rotated is fine.
    const l2 = clone()
    const q = l2.sheets[0].placements[0]
    ;[q.w, q.h] = [q.h, q.w]
    q.rotated = !q.rotated
    expect(check(l2)).toBeNull()
  })

  it('rejects non-integer or non-finite coordinates', () => {
    for (const bad of [1.5, NaN, Infinity]) {
      const l = clone()
      l.sheets[0].placements[0].x = bad
      expect(check(l)).toMatch(/whole number/)
    }
  })
})
