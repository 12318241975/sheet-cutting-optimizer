/**
 * Parser for the two input lists (required pieces, sheet inventory) plus
 * small helpers the inputs panel needs. Pure TypeScript: no UI imports.
 *
 * Accepted line formats (spaces ignored):
 *   600x400x4, side panel     separators x X × *; label after the first comma
 *   600x400                   quantity defaults to 1
 *   1000x2000x*  1000*2000**  sheets only: * quantity = unlimited
 *   600<TAB>400<TAB>4<TAB>side panel     spreadsheet paste (tab columns)
 *   600,400,4,side panel      comma columns (only when there is no x/×/* separator)
 */
import type { Piece, Settings, SheetStock } from '../types'
import { mmToLen } from '../units'

export interface ParsedLine<T> {
  /** 1-based line in the textarea. */
  line: number
  /** The line's text, without the line ending. */
  text: string
  value?: T
  error?: string
  /** Set when the line was deliberately ignored (e.g. a pasted header row). */
  note?: string
}

export interface PiecesParse {
  pieces: Piece[]
  /** Every non-blank line, in order. */
  lines: ParsedLine<Piece>[]
  errors: ParsedLine<Piece>[]
}

export interface StockParse {
  stock: SheetStock[]
  lines: ParsedLine<SheetStock>[]
  errors: ParsedLine<SheetStock>[]
}

/** Largest accepted length or width, mm (10 m). */
export const MAX_SIZE_MM = 10000
/** Smallest piece or sheet side. Keeps absurd inputs (0.1 mm × 10 000) from overwhelming the solver. */
export const MIN_SIZE_MM = 1
/** Largest accepted quantity on one line. */
export const MAX_QUANTITY = 10000

const EXPECTED = 'expected length x width x quantity, e.g. 600x400x2'
const SEPARATOR = /[xX×*]/

type Kind = 'piece' | 'stock'

interface RawEntry {
  length: string
  width: string
  /** undefined = left off; '*' = unlimited. */
  quantity?: string
  label?: string
}

type Split = { entry: RawEntry } | { error: string }

/** "Line 3: width must be a positive number". */
export function lineMessage(l: ParsedLine<unknown>): string {
  return `Line ${l.line}: ${l.error ?? l.note ?? 'ok'}`
}

function splitDims(head: string, label: string | undefined): Split {
  if (/\d\s+[^\d\sxX×*.+-]/.test(head)) {
    return { error: 'put a comma before the label, e.g. 600x400x4, side panel' }
  }
  let norm = head.replace(/\s+/g, '').replace(/[xX×]/g, '*')
  let quantity: string | undefined
  if (norm.endsWith('**')) {
    quantity = '*'
    norm = norm.slice(0, -2)
  }
  const parts = norm.split('*')
  if (parts.length > 1 && parts[parts.length - 1] === '' && parts.slice(0, -1).every((p) => p !== '')) {
    return { error: 'line ends with a separator: add a quantity (or * for unlimited sheets)' }
  }
  if (parts.some((p) => p === '')) return { error: `empty value between separators; ${EXPECTED}` }
  if (parts.length > (quantity ? 2 : 3)) return { error: `too many values; ${EXPECTED}` }
  if (parts.length < 2) return { error: EXPECTED }
  return { entry: { length: parts[0], width: parts[1], quantity: quantity ?? parts[2], label } }
}

function splitColumns(cols: string[]): Split {
  const trimmed = cols.map((c) => c.trim())
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') trimmed.pop()
  if (trimmed.length > 0 && SEPARATOR.test(trimmed[0])) {
    // "600x400 <tab> 4 <tab> label": a size cell without quantity, then a
    // whole-number quantity column.
    const sizeOnly = trimmed[0].replace(/\s+/g, '').split(/[xX×*]/).length === 2
    if (sizeOnly && trimmed.length > 1 && /^(\d+|\*)$/.test(trimmed[1].replace(/\s+/g, ''))) {
      const label = trimmed.slice(2).filter(Boolean).join(', ')
      return splitDims(`${trimmed[0]}x${trimmed[1]}`, label || undefined)
    }
    const label = trimmed.slice(1).filter(Boolean).join(', ')
    return splitDims(trimmed[0], label || undefined)
  }
  if (trimmed.length < 2) return { error: EXPECTED }
  const label = trimmed.slice(3).filter(Boolean).join(', ')
  const num = (s: string | undefined) => (s === undefined ? undefined : s.replace(/\s+/g, ''))
  return {
    entry: {
      length: num(trimmed[0])!,
      width: num(trimmed[1])!,
      quantity: num(trimmed[2]) || undefined,
      label: label || undefined,
    },
  }
}

function splitLine(text: string): Split {
  if (text.includes('\t')) return splitColumns(text.split('\t'))
  const comma = text.indexOf(',')
  const head = comma < 0 ? text : text.slice(0, comma)
  if (SEPARATOR.test(head)) {
    const label = comma < 0 ? undefined : text.slice(comma + 1).trim()
    return splitDims(head, label || undefined)
  }
  if (comma >= 0) return splitColumns(text.split(','))
  return { error: EXPECTED }
}

function parseSize(token: string, name: string): number | string {
  if (token === '') return `${name} is missing`
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) return `${name} "${token}" is not a number`
  const mm = Number(token)
  if (!(mm > 0)) return `${name} must be a positive number`
  if (mm > MAX_SIZE_MM) return `${name} ${token} mm is too large (max ${MAX_SIZE_MM} mm = 10 m)`
  if (mm < MIN_SIZE_MM) return `${name} must be at least ${MIN_SIZE_MM} mm`
  const len = mmToLen(mm)
  return len
}

function parseQuantity(token: string | undefined, kind: Kind): number | null | { error: string } {
  if (token === undefined) return 1
  if (token === '*') {
    return kind === 'stock'
      ? null
      : { error: 'pieces need a number for quantity; * (unlimited) is only for sheets' }
  }
  if (!/^\+?\d+$/.test(token) || Number(token) < 1) return { error: 'quantity must be a whole number ≥ 1' }
  const n = Number(token)
  if (n > MAX_QUANTITY) return { error: `quantity must be at most ${MAX_QUANTITY}` }
  return n
}

interface Entry {
  w: number
  h: number
  quantity: number | null
  label?: string
}

function parseEntry(text: string, kind: Kind): Entry | { error: string } {
  const split = splitLine(text)
  if ('error' in split) return split
  const { entry } = split
  const w = parseSize(entry.length, 'length')
  if (typeof w === 'string') return { error: w }
  const h = parseSize(entry.width, 'width')
  if (typeof h === 'string') return { error: h }
  const quantity = parseQuantity(entry.quantity, kind)
  if (quantity !== null && typeof quantity === 'object') return quantity
  if (kind === 'stock' && entry.label) {
    return { error: 'sheet lines take no label (remove the text after the size)' }
  }
  return { w, h, quantity, label: entry.label }
}

function parseList<T>(
  text: string,
  kind: Kind,
  build: (e: Entry, index: number) => T,
): { values: T[]; lines: ParsedLine<T>[]; errors: ParsedLine<T>[] } {
  const values: T[] = []
  const lines: ParsedLine<T>[] = []
  const errors: ParsedLine<T>[] = []
  let seenContent = false
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = i + 1
    const trimmed = raw.trim()
    if (trimmed === '') return
    const isFirst = !seenContent
    seenContent = true
    // A pasted spreadsheet header ("Length  Width  Qty") is ignored, but only
    // as the first non-blank line, only if it holds no digits at all, and only
    // if it has columns (tab or comma) — a lone word is an error, not dropped.
    if (isFirst && !/\d/.test(trimmed) && /\p{L}/u.test(trimmed) && /[\t,]/.test(trimmed)) {
      lines.push({ line, text: raw, note: 'ignored (looks like a header row)' })
      return
    }
    const result = parseEntry(trimmed, kind)
    if ('error' in result) {
      const parsed: ParsedLine<T> = { line, text: raw, error: result.error }
      lines.push(parsed)
      errors.push(parsed)
      return
    }
    const value = build(result, values.length)
    values.push(value)
    lines.push({ line, text: raw, value })
  })
  return { values, lines, errors }
}

export function parsePieces(text: string): PiecesParse {
  const r = parseList<Piece>(text, 'piece', (e, i) => {
    const piece: Piece = { id: `p${i + 1}`, w: e.w, h: e.h, quantity: e.quantity ?? 1 }
    if (e.label) piece.label = e.label
    return piece
  })
  return { pieces: r.values, lines: r.lines, errors: r.errors }
}

export function parseStock(text: string): StockParse {
  const r = parseList<SheetStock>(text, 'stock', (e, i) => ({
    id: `s${i + 1}`,
    w: e.w,
    h: e.h,
    quantity: e.quantity,
  }))
  return { stock: r.values, lines: r.lines, errors: r.errors }
}

/**
 * Ids of pieces that fit on no sheet (usable area = sheet minus edge trim on
 * every side). The rotated orientation counts only if the piece may rotate
 * (its override, else settings.allowRotation). With no stock, returns [].
 */
export function findOversize(pieces: Piece[], stock: SheetStock[], settings: Settings): string[] {
  if (stock.length === 0) return []
  const trim = 2 * settings.edgeTrim
  return pieces
    .filter((p) => {
      const rotate = p.canRotate ?? settings.allowRotation
      return !stock.some((s) => {
        const uw = s.w - trim
        const uh = s.h - trim
        return (p.w <= uw && p.h <= uh) || (rotate && p.h <= uw && p.w <= uh)
      })
    })
    .map((p) => p.id)
}

/** Key used for per-piece rotation overrides: stable while the user edits other lines. */
export function pieceKey(p: Piece): string {
  return `${p.w}x${p.h}|${p.label ?? ''}`
}

/** Copies of `pieces` with canRotate set from `overrides` (keyed by pieceKey). */
export function applyRotationOverrides(pieces: Piece[], overrides: Record<string, boolean>): Piece[] {
  return pieces.map((p) => {
    const key = pieceKey(p)
    return Object.prototype.hasOwnProperty.call(overrides, key)
      ? { ...p, canRotate: overrides[key] }
      : { ...p }
  })
}
