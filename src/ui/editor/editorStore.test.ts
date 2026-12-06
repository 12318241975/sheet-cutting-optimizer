import { beforeEach, describe, expect, it } from 'vitest'
import { benchmark } from '../../../tests/fixtures/jobs'
import { separated, validateLayout } from '../../../tests/validator'
import { usableRect } from '../../cutTree'
import { guillotinePacker } from '../../solver/guillotine'
import { stripPacker } from '../../solver/strip'
import type { Layout, Placement, Settings } from '../../types'
import { createEditorStore, type EditorStore } from './editorStore'
import { findFreeSpot } from './geometry'
import { pinwheel } from './testing'

const settings: Settings = { ...benchmark.settings, sort: 'area' }
const solved = stripPacker.pack(benchmark.pieces, benchmark.stock, settings)
const ctx = { pieces: benchmark.pieces, stock: benchmark.stock, settings }

const placedCount = (l: Layout) => l.sheets.reduce((n, s) => n + s.placements.length, 0)
const totalCount = (l: Layout) => placedCount(l) + l.unplaced.length
const find = (l: Layout, uid: string): Placement | undefined =>
  l.sheets.flatMap((s) => s.placements).find((p) => p.uid === uid)
const sheetOf = (l: Layout, uid: string) => l.sheets.find((s) => s.placements.some((p) => p.uid === uid))

function noOverlaps(l: Layout, kerf: number) {
  for (const s of l.sheets)
    for (let i = 0; i < s.placements.length; i++)
      for (let j = i + 1; j < s.placements.length; j++)
        expect(separated(s.placements[i], s.placements[j], kerf)).toBe(true)
}

let store: EditorStore
beforeEach(() => {
  store = createEditorStore()
  store.getState().load(solved, ctx)
})

describe('fixture layout', () => {
  it('is valid before editing', () => {
    expect(validateLayout(solved, benchmark.pieces, benchmark.stock, settings)).toEqual([])
    expect(store.getState().valid).toBe(true)
    expect(solved.sheets.length).toBeGreaterThanOrEqual(2)
  })
})

describe('dropping onto another piece', () => {
  const [a, b] = solved.sheets[0].placements

  it('never commits an overlap: snaps to a free spot or reverts', () => {
    const outcome = store
      .getState()
      .drop([a.uid], solved.sheets[0].id, { x: b.x, y: b.y }, { searchDist: 50000 })
    expect(['adjusted', 'reverted']).toContain(outcome)
    const l = store.getState().layout!
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, settings, { requireTree: false })).toEqual([])
    noOverlaps(l, settings.kerf)
    expect(store.getState().valid).toBe(true)
  })

  it('reverts when there is no free spot within reach', () => {
    const outcome = store.getState().drop([a.uid], solved.sheets[0].id, { x: b.x, y: b.y }, { searchDist: 0 })
    expect(outcome).toBe('reverted')
    expect(store.getState().layout).toBe(solved)
    expect(store.getState().notice).toMatch(/No room/)
    expect(store.getState().canUndo).toBe(false)
  })

  it('works on guillotine-packer layouts too', () => {
    const g = guillotinePacker.pack(benchmark.pieces, benchmark.stock, settings)
    store.getState().load(g, ctx)
    const ps = g.sheets[0].placements
    for (const target of ps.slice(1, 6)) {
      store.getState().drop([ps[0].uid], g.sheets[0].id, { x: target.x + 10, y: target.y + 10 }, {})
      noOverlaps(store.getState().layout!, settings.kerf)
    }
    expect(
      validateLayout(store.getState().layout!, benchmark.pieces, benchmark.stock, settings, {
        requireTree: false,
      }),
    ).toEqual([])
  })
})

describe('undo / redo / reset', () => {
  it('undo restores the exact previous state; redo re-applies; reset returns the solver result', () => {
    const before = structuredClone(solved)
    const s = store.getState()
    const sheet2 = solved.sheets[1]
    const moving = solved.sheets[0].placements[0]
    const spot = findFreeSpot(
      moving.w,
      moving.h,
      sheet2.placements,
      usableRect(sheet2, settings),
      settings.kerf,
    )!
    expect(s.drop([moving.uid], sheet2.id, spot)).toBe('moved')
    const afterMove = structuredClone(store.getState().layout!)
    expect(sheetOf(afterMove, moving.uid)!.id).toBe(sheet2.id)

    store.getState().toTray([solved.sheets[0].placements[1].uid])
    const afterTray = structuredClone(store.getState().layout!)

    store.getState().undo()
    expect(store.getState().layout).toEqual(afterMove)
    store.getState().undo()
    expect(store.getState().layout).toEqual(before)
    expect(store.getState().layout).toBe(solved)
    expect(store.getState().canUndo).toBe(false)

    store.getState().redo()
    expect(store.getState().layout).toEqual(afterMove)
    store.getState().redo()
    expect(store.getState().layout).toEqual(afterTray)
    expect(store.getState().canRedo).toBe(false)

    store.getState().reset()
    expect(store.getState().layout).toEqual(before)
    // Reset itself is undoable.
    store.getState().undo()
    expect(store.getState().layout).toEqual(afterTray)
  })

  it('the solver result is never mutated by edits', () => {
    const before = structuredClone(solved)
    const uid = solved.sheets[0].placements[0].uid
    store.getState().toTray([uid])
    store.getState().autoPlace(uid)
    store.getState().rotate([uid])
    store.getState().nudge(10, 0, [uid])
    expect(solved).toEqual(before)
  })
})

describe('rotation', () => {
  beforeEach(() => store.getState().load(pinwheel.layout, pinwheel))

  it('respects canRotate', () => {
    store.getState().autoPlace('d#0')
    const before = store.getState().layout
    expect(store.getState().rotate(['d#0'])).toBe(false)
    expect(store.getState().notice).toMatch(/not allowed/)
    expect(store.getState().layout).toBe(before)
  })

  it('respects settings.allowRotation when the piece has no override', () => {
    store.getState().setContext({ ...pinwheel, settings: { ...pinwheel.settings, allowRotation: false } })
    expect(store.getState().rotate(['a#0'])).toBe(false)
  })

  it('rejects rotating into a collision', () => {
    // a (6000 × 4000 at 0,0) rotated is 4000 × 6000: it would run into c? No — into nothing;
    // b (3700 × 6000 at 6300,0) rotated is 6000 × 3700 and would leave the sheet.
    const before = store.getState().layout
    expect(store.getState().rotate(['b#0'])).toBe(false)
    expect(store.getState().notice).toMatch(/overlap|leave/)
    expect(store.getState().layout).toBe(before)
    // c (6000 × 3700 at 4000,6300) rotated is 3700 × 6000: off the bottom edge.
    expect(store.getState().rotate(['c#0'])).toBe(false)
  })

  it('rotates when there is room, and undo restores it', () => {
    const before = store.getState().layout
    expect(store.getState().rotate(['a#0'])).toBe(true)
    const a = find(store.getState().layout!, 'a#0')!
    expect(a).toMatchObject({ x: 0, y: 0, w: 4000, h: 6000, rotated: true })
    store.getState().undo()
    expect(store.getState().layout).toBe(before)
  })
})

describe('moving between sheets and the tray', () => {
  it('keeps piece counts right', () => {
    const total = totalCount(solved)
    const s = store.getState()
    const uids = solved.sheets[0].placements.slice(0, 3).map((p) => p.uid)
    s.toTray(uids)
    let l = store.getState().layout!
    expect(l.unplaced.map((u) => u.uid)).toEqual(expect.arrayContaining(uids))
    expect(totalCount(l)).toBe(total)
    expect(placedCount(l)).toBe(placedCount(solved) - 3)

    // Back from the tray onto sheet 2 (drag) and auto-placed.
    const sheet2 = l.sheets[1]
    const p0 = find(solved, uids[0])!
    const spot = findFreeSpot(p0.w, p0.h, sheet2.placements, usableRect(sheet2, settings), settings.kerf)!
    expect(store.getState().drop([uids[0]], sheet2.id, spot, { rotated: p0.rotated })).toBe('moved')
    expect(store.getState().autoPlace(uids[1])).toBe(true)
    expect(store.getState().autoPlace(uids[2])).toBe(true)
    l = store.getState().layout!
    expect(l.unplaced).toEqual(solved.unplaced)
    expect(totalCount(l)).toBe(total)
    expect(sheetOf(l, uids[0])!.id).toBe(sheet2.id)
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, settings, { requireTree: false })).toEqual([])
  })

  it('moves a selected group together', () => {
    const sheet1 = solved.sheets[0]
    const sheet2 = solved.sheets[1]
    const group = sheet1.placements.slice(0, 2)
    const s = store.getState()
    s.setSelection(group.map((p) => p.uid))
    const minX = Math.min(...group.map((p) => p.x))
    const minY = Math.min(...group.map((p) => p.y))
    const out = s.drop(
      group.map((p) => p.uid),
      sheet2.id,
      { x: usableRect(sheet2, settings).x, y: sheet2.h - 9000 },
      { searchDist: 50000 },
    )
    expect(['moved', 'adjusted']).toContain(out)
    const l = store.getState().layout!
    const moved = group.map((p) => find(l, p.uid)!)
    expect(moved.every((p) => sheetOf(l, p.uid)!.id === sheet2.id)).toBe(true)
    // Relative offsets are kept.
    const dx = moved[0].x - (group[0].x - minX)
    const dy = moved[0].y - (group[0].y - minY)
    moved.forEach((p, i) => {
      expect(p.x - dx).toBe(group[i].x - minX)
      expect(p.y - dy).toBe(group[i].y - minY)
    })
    expect(totalCount(l)).toBe(totalCount(solved))
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, settings, { requireTree: false })).toEqual([])
  })

  it('nudge rejects collisions and the sheet edge', () => {
    const p = solved.sheets[0].placements.find((q) => q.x === usableRect(solved.sheets[0], settings).x)!
    expect(store.getState().nudge(-10, 0, [p.uid])).toBe(false)
    expect(store.getState().layout).toBe(solved)
  })

  it('locked pieces stay put; lockedLayout keeps only them', () => {
    const uid = solved.sheets[0].placements[0].uid
    store.getState().toggleLock([uid])
    expect(find(store.getState().layout!, uid)!.locked).toBe(true)
    expect(store.getState().drop([uid], solved.sheets[1].id, { x: 0, y: 0 })).toBe('reverted')
    const locked = store.getState().lockedLayout()!
    expect(placedCount(locked)).toBe(1)
    expect(totalCount(locked)).toBe(totalCount(solved))
    store.getState().toggleLock([uid])
    expect(find(store.getState().layout!, uid)!.locked).toBeUndefined()
  })
})

describe('guillotine check', () => {
  it('flags a pinwheel edit', () => {
    store.getState().load(pinwheel.layout, pinwheel)
    expect(store.getState().nonGuillotine).toEqual([])
    expect(store.getState().drop(['d#0'], 'sheet-1', pinwheel.closeAt)).toBe('moved')
    const l = store.getState().layout!
    expect(store.getState().nonGuillotine).toEqual(['sheet-1'])
    expect(l.sheets[0].cutTree).toBeNull()
    expect(store.getState().valid).toBe(true)
    expect(
      validateLayout(l, pinwheel.pieces, pinwheel.stock, pinwheel.settings, {
        requireTree: false,
        checkUnplaced: false,
      }),
    ).toEqual([])
    store.getState().undo()
    expect(store.getState().nonGuillotine).toEqual([])
  })

  it('rebuilds cut trees of edited sheets so they stay valid', () => {
    const uid = solved.sheets[0].placements[0].uid
    store.getState().toTray([uid])
    const l = store.getState().layout!
    expect(l.sheets[0].cutTree).not.toBeNull()
    expect(validateLayout(l, benchmark.pieces, benchmark.stock, settings, { checkUnplaced: false })).toEqual(
      [],
    )
  })
})

describe('validity', () => {
  it('a settings change that makes pieces overlap marks the layout invalid', () => {
    store.getState().setContext({ ...ctx, settings: { ...settings, kerf: 200 } })
    expect(store.getState().valid).toBe(false)
    expect(store.getState().issues.size).toBeGreaterThan(0)
  })
})

describe('review fixes', () => {
  it('never loses a piece whose size is unknown when it is moved between sheets', async () => {
    const { applyMoves } = await import('./edit')
    const { stripPacker } = await import('../../solver/strip')
    const { benchmark } = await import('../../../tests/fixtures/jobs')
    const layout = stripPacker.pack(benchmark.pieces, benchmark.stock, {
      ...benchmark.settings,
      sort: 'area',
    })
    const ghost = { ...layout.sheets[0].placements[0], uid: 'zz#0', pieceId: 'zz' }
    const withGhost = {
      ...layout,
      sheets: layout.sheets.map((s, i) => (i === 0 ? { ...s, placements: [...s.placements, ghost] } : s)),
    }
    const pieces = new Map(benchmark.pieces.map((p) => [p.id, p]))
    const moved = applyMoves(
      withGhost,
      [{ uid: 'zz#0', to: { sheetId: layout.sheets[1].id, x: 0, y: 0, rotated: false } }],
      pieces,
      benchmark.settings,
    )
    const count = (l: typeof layout) =>
      l.sheets.reduce((n, s) => n + s.placements.length, 0) + l.unplaced.length
    expect(count(moved)).toBe(count(withGhost))
  })
})
