import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type Piece, type SheetStock } from '../types'
import {
  applyRotationOverrides,
  findOversize,
  lineMessage,
  MAX_QUANTITY,
  parsePieces,
  parseStock,
  pieceKey,
} from './index'

const one = (text: string) => parsePieces(text)
const firstError = (text: string) => parsePieces(text).errors[0]?.error ?? ''
const stockError = (text: string) => parseStock(text).errors[0]?.error ?? ''

describe('parsePieces: examples from the brief', () => {
  it('parses the brief Required pieces example', () => {
    const r = parsePieces('600x400x4, side panel\n300x300x10\n150x75x24, spacer')
    expect(r.errors).toEqual([])
    expect(r.pieces).toEqual([
      { id: 'p1', w: 6000, h: 4000, quantity: 4, label: 'side panel' },
      { id: 'p2', w: 3000, h: 3000, quantity: 10 },
      { id: 'p3', w: 1500, h: 750, quantity: 24, label: 'spacer' },
    ])
  })

  it('defaults quantity to 1 (600x400)', () => {
    expect(one('600x400').pieces).toEqual([{ id: 'p1', w: 6000, h: 4000, quantity: 1 }])
  })

  it.each([
    ['600x400x4'],
    ['600X400X4'],
    ['600×400×4'],
    ['600*400*4'],
    ['600 x 400 x 4'],
    ['  600  x400 X 4  '],
    ['600x400*4'],
  ])('accepts separators and ignores spaces: %s', (text) => {
    const r = one(text)
    expect(r.errors).toEqual([])
    expect(r.pieces[0]).toMatchObject({ w: 6000, h: 4000, quantity: 4 })
  })

  it('maps A x B to w = A, h = B', () => {
    expect(one('100x2000x1').pieces[0]).toMatchObject({ w: 1000, h: 20000 })
  })

  it('ignores blank lines and keeps 1-based textarea line numbers', () => {
    const r = parsePieces('\n600x400x4\n\n   \n300x300\n')
    expect(r.pieces.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(r.lines.map((l) => l.line)).toEqual([2, 5])
  })

  it('handles Windows line endings', () => {
    const r = parsePieces('600x400x4, side\r\n300x300x10\r\n')
    expect(r.errors).toEqual([])
    expect(r.pieces).toHaveLength(2)
    expect(r.pieces[0].label).toBe('side')
    expect(r.lines[0].text).toBe('600x400x4, side')
  })

  it('stores decimal mm as 0.1 mm integers', () => {
    expect(one('600.5x400.25x2').pieces[0]).toMatchObject({ w: 6005, h: 4003 })
  })

  it('numbers piece ids in order of valid lines only', () => {
    const r = parsePieces('600x400\nbad line\n300x300')
    expect(r.pieces.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(r.errors.map((e) => e.line)).toEqual([2])
  })

  it('keeps the whole label after the first comma, trimmed', () => {
    expect(one('600x400x4,  side panel, left ').pieces[0].label).toBe('side panel, left')
    expect(one('600x400x4,').pieces[0].label).toBeUndefined()
  })
})

describe('parsePieces: spreadsheet paste', () => {
  it('accepts tab-separated columns', () => {
    const r = parsePieces('600\t400\t4\tside panel\n300\t300\t10')
    expect(r.errors).toEqual([])
    expect(r.pieces).toEqual([
      { id: 'p1', w: 6000, h: 4000, quantity: 4, label: 'side panel' },
      { id: 'p2', w: 3000, h: 3000, quantity: 10 },
    ])
  })

  it('accepts comma-separated columns', () => {
    const r = parsePieces('600,400,4,side panel\n300, 300, 10\n150,75')
    expect(r.errors).toEqual([])
    expect(r.pieces.map((p) => [p.w, p.h, p.quantity, p.label])).toEqual([
      [6000, 4000, 4, 'side panel'],
      [3000, 3000, 10, undefined],
      [1500, 750, 1, undefined],
    ])
  })

  it('treats an empty quantity column as 1 and tolerates trailing empty columns', () => {
    const r = parsePieces('600\t400\t\tshelf\n300\t300\t2\t\t')
    expect(r.errors).toEqual([])
    expect(r.pieces.map((p) => [p.quantity, p.label])).toEqual([
      [1, 'shelf'],
      [2, undefined],
    ])
  })

  it('accepts a size cell followed by a label column', () => {
    expect(one('600x400x4\tside panel').pieces[0]).toMatchObject({
      w: 6000,
      quantity: 4,
      label: 'side panel',
    })
  })

  it('skips a header row on the first line, with a note', () => {
    const r = parsePieces('Length\tWidth\tQty\tLabel\n600\t400\t4\tside')
    expect(r.errors).toEqual([])
    expect(r.pieces).toHaveLength(1)
    expect(r.lines[0]).toMatchObject({ line: 1, note: expect.stringMatching(/header/i) })
    expect(r.lines[0].value).toBeUndefined()
  })

  it('skips a comma header row too', () => {
    const r = parsePieces('Length,Width,Qty\n600,400,4')
    expect(r.errors).toEqual([])
    expect(r.pieces).toHaveLength(1)
  })

  it('does not skip a wordy line that is not the first line', () => {
    const r = parsePieces('600x400\nLength\tWidth')
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].line).toBe(2)
  })
})

describe('parsePieces: errors', () => {
  it('never drops a bad line silently', () => {
    const r = parsePieces('600x400x4\nnonsense 12\n-5x10\n300x300')
    expect(r.lines).toHaveLength(4)
    expect(r.errors.map((e) => e.line)).toEqual([2, 3])
    for (const e of r.errors) expect(e.error).toBeTruthy()
  })

  it('rejects zero and negative sizes', () => {
    expect(firstError('0x400')).toBe('length must be a positive number')
    expect(firstError('600x-400')).toBe('width must be a positive number')
    expect(firstError('600x0x3')).toBe('width must be a positive number')
  })

  it('rejects sizes under 1 mm', () => {
    expect(firstError('0.01x400')).toMatch(/length must be at least 1 mm/)
  })

  it('rejects absurd sizes over 10 m', () => {
    expect(firstError('10001x400')).toMatch(/length .*too large.*10000 mm/)
    expect(one('10000x400').errors).toEqual([])
  })

  it('rejects bad quantities', () => {
    expect(firstError('600x400x0')).toBe('quantity must be a whole number ≥ 1')
    expect(firstError('600x400x2.5')).toBe('quantity must be a whole number ≥ 1')
    expect(firstError('600x400x-2')).toBe('quantity must be a whole number ≥ 1')
    expect(firstError('600,400,abc')).toBe('quantity must be a whole number ≥ 1')
    expect(firstError(`600x400x${MAX_QUANTITY + 1}`)).toMatch(/at most/)
  })

  it('rejects * quantity for pieces', () => {
    expect(firstError('600x400x*')).toMatch(/pieces need a number/)
    expect(firstError('600*400**')).toMatch(/pieces need a number/)
  })

  it('rejects non-numbers', () => {
    expect(firstError('abcx400')).toMatch(/length "abc" is not a number/)
    expect(firstError('600x4o0')).toMatch(/width "4o0" is not a number/)
  })

  it('explains missing structure', () => {
    expect(firstError('600')).toMatch(/expected length x width x quantity/)
    expect(firstError('600 400 4')).toMatch(/expected length x width x quantity/)
    expect(firstError('600x400x4x2')).toMatch(/too many values/)
    expect(firstError('600xx400')).toMatch(/empty value/)
    expect(firstError('600x400x')).toMatch(/ends with a separator/)
  })

  it('asks for a comma before a label', () => {
    expect(firstError('600x400x4 side panel')).toMatch(/comma/)
  })

  it('formats messages with the line number', () => {
    const r = parsePieces('600x400\n\n600x0')
    expect(lineMessage(r.errors[0])).toBe('Line 3: width must be a positive number')
  })
})

describe('parseStock', () => {
  it('parses the brief Sheet inventory example', () => {
    const r = parseStock('1220x2440x3\n1000x2000x*')
    expect(r.errors).toEqual([])
    expect(r.stock).toEqual([
      { id: 's1', w: 12200, h: 24400, quantity: 3 },
      { id: 's2', w: 10000, h: 20000, quantity: null },
    ])
  })

  it.each([
    ['1000*2000**'],
    ['1000 x 2000 x *'],
    ['1000X2000X*'],
    ['1000×2000×*'],
    ['1000\t2000\t*'],
    ['1000,2000,*'],
  ])('parses unlimited quantity: %s', (text) => {
    const r = parseStock(text)
    expect(r.errors).toEqual([])
    expect(r.stock[0]).toEqual({ id: 's1', w: 10000, h: 20000, quantity: null })
  })

  it('parses * as a separator with a numeric quantity', () => {
    expect(parseStock('1000*2000*5').stock[0]).toEqual({ id: 's1', w: 10000, h: 20000, quantity: 5 })
  })

  it('defaults quantity to 1', () => {
    expect(parseStock('1220x2440').stock[0].quantity).toBe(1)
  })

  it('rejects a trailing lone * as ambiguous', () => {
    expect(stockError('1000x2000*')).toMatch(/ends with a separator/)
  })

  it('rejects labels on sheets', () => {
    expect(stockError('1220x2440x3, birch')).toMatch(/no label/)
  })

  it('rejects bad sizes and quantities', () => {
    expect(stockError('1220x0x3')).toBe('width must be a positive number')
    expect(stockError('1220x2440x0')).toBe('quantity must be a whole number ≥ 1')
    expect(stockError('20000x2440')).toMatch(/too large/)
  })

  it('numbers stock ids s1, s2… over valid lines', () => {
    const r = parseStock('1220x2440x3\nfoo\n1000x2000x*')
    expect(r.stock.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(r.errors[0].line).toBe(2)
  })
})

describe('findOversize', () => {
  const stock: SheetStock[] = [
    { id: 's1', w: 12200, h: 24400, quantity: 3 },
    { id: 's2', w: 10000, h: 20000, quantity: null },
  ]
  const piece = (id: string, w: number, h: number, canRotate?: boolean): Piece => ({
    id,
    w,
    h,
    quantity: 1,
    canRotate,
  })

  it('flags pieces that fit no sheet in either orientation', () => {
    const pieces = [piece('p1', 6000, 4000), piece('p2', 13000, 13000), piece('p3', 25000, 1000)]
    expect(findOversize(pieces, stock, DEFAULT_SETTINGS)).toEqual(['p2', 'p3'])
  })

  it('accepts a piece that fits only when rotated, if it may rotate', () => {
    const p = piece('p1', 24000, 1000)
    expect(findOversize([p], stock, DEFAULT_SETTINGS)).toEqual([])
    expect(findOversize([{ ...p, canRotate: false }], stock, DEFAULT_SETTINGS)).toEqual(['p1'])
    expect(findOversize([p], stock, { ...DEFAULT_SETTINGS, allowRotation: false })).toEqual(['p1'])
  })

  it('subtracts the edge trim on every side', () => {
    const fixed = { ...DEFAULT_SETTINGS, allowRotation: false }
    const p = piece('p1', 12200, 1000)
    expect(findOversize([p], stock, fixed)).toEqual([])
    expect(findOversize([p], stock, { ...fixed, edgeTrim: 50 })).toEqual(['p1'])
    expect(findOversize([piece('p2', 12100, 1000)], stock, { ...fixed, edgeTrim: 50 })).toEqual([])
  })

  it('flags nothing when there is no stock', () => {
    expect(findOversize([piece('p1', 99999, 99999)], [], DEFAULT_SETTINGS)).toEqual([])
  })
})

describe('pieceKey and applyRotationOverrides', () => {
  it('keys by size and label, stable across id changes', () => {
    const a = parsePieces('600x400x4, side').pieces[0]
    const b = parsePieces('100x100\n600x400x9, side').pieces[1]
    expect(pieceKey(a)).toBe('6000x4000|side')
    expect(pieceKey(b)).toBe(pieceKey(a))
    expect(pieceKey(parsePieces('600x400').pieces[0])).toBe('6000x4000|')
  })

  it('sets canRotate from overrides and leaves others alone', () => {
    const pieces = parsePieces('600x400x4, side\n300x300').pieces
    const out = applyRotationOverrides(pieces, { '6000x4000|side': false, 'unused|': true })
    expect(out[0].canRotate).toBe(false)
    expect(out[1].canRotate).toBeUndefined()
    expect(pieces[0].canRotate).toBeUndefined() // input not mutated
  })
})

describe('review fixes', () => {
  it('reads a size cell followed by a quantity column', () => {
    const r = parsePieces('600x400\t4\tside panel')
    expect(r.errors).toEqual([])
    expect(r.pieces[0]).toMatchObject({ w: 6000, h: 4000, quantity: 4, label: 'side panel' })
    expect(parseStock('1220x2440\t*').stock[0].quantity).toBeNull()
  })

  it('does not drop a lone word on the first line', () => {
    const r = parsePieces('side panel\n600x400x2')
    expect(r.errors).toHaveLength(1)
    expect(parsePieces('Length\tWidth\tQty\n600\t400\t2').errors).toEqual([])
  })

  it('rejects sides under 1 mm', () => {
    expect(parsePieces('0.5x100').errors[0].error).toMatch(/at least 1 mm/)
  })
})
