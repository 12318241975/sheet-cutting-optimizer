import { describe, expect, it } from 'vitest'
import { letterFor, pieceStyles } from './pieceStyle'

describe('pieceStyle', () => {
  it('letters run A..Z, AA..', () => {
    expect(letterFor(0)).toBe('A')
    expect(letterFor(25)).toBe('Z')
    expect(letterFor(26)).toBe('AA')
    expect(letterFor(27)).toBe('AB')
  })

  it('same size (either orientation) shares a style', () => {
    const s = pieceStyles([
      { id: 'p1', w: 600, h: 400, quantity: 1 },
      { id: 'p2', w: 300, h: 300, quantity: 1 },
      { id: 'p3', w: 400, h: 600, quantity: 1, label: 'door' },
    ])
    expect(s.get('p1')).toEqual(s.get('p3'))
    expect(s.get('p2')!.letter).toBe('B')
  })
})
