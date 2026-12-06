import { describe, expect, it } from 'vitest'
import { canRedo, canUndo, initHistory, pushHistory, redo, undo } from './history'

describe('history', () => {
  it('undoes and redoes in order', () => {
    let h = initHistory({ n: 0 })
    h = pushHistory(h, { n: 1 })
    h = pushHistory(h, { n: 2 })
    h = undo(h)
    expect(h.present).toEqual({ n: 1 })
    h = undo(h)
    expect(h.present).toEqual({ n: 0 })
    expect(canUndo(h)).toBe(false)
    expect(undo(h)).toBe(h)
    h = redo(redo(h))
    expect(h.present).toEqual({ n: 2 })
    expect(canRedo(h)).toBe(false)
  })

  it('a new step clears the redo stack', () => {
    let h = pushHistory(initHistory(0), 1)
    h = pushHistory(undo(h), 5)
    expect(h.present).toBe(5)
    expect(canRedo(h)).toBe(false)
    expect(undo(h).present).toBe(0)
  })

  it('drops the oldest entries past the limit', () => {
    let h = initHistory(0)
    for (let i = 1; i <= 10; i++) h = pushHistory(h, i, 3)
    expect(h.past).toEqual([7, 8, 9])
  })
})
