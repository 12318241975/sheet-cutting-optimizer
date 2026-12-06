/**
 * Save / load a project as JSON (version 1). Parsing never throws: bad files
 * return a clear error. Settings missing in the file fall back to defaults
 * (so older files keep loading when settings are added); a present field of
 * the wrong type or outside the Settings panel's range is an error (never
 * silently clamped).
 *
 * Stored cut trees are not trusted: they are dropped on load (`cutTree: null`)
 * and the app rebuilds them. Once the app has parsed the file's piece and
 * stock lists, it checks each layout against them with `checkProjectLayout`.
 */
import { MAX_SIZE_MM } from '../parser'
import {
  DEFAULT_SETTINGS,
  UNITS_PER_MM,
  type Layout,
  type Piece,
  type PieceInstance,
  type Placement,
  type Settings,
  type Sheet,
  type SheetStock,
} from '../types'

export const PROJECT_VERSION = 1
export const PROJECT_APP = 'sheet-cutting-optimizer'

export interface Project {
  version: typeof PROJECT_VERSION
  name: string
  piecesText: string
  stockText: string
  settings: Settings
  rotationOverrides: Record<string, boolean>
  /** The current (possibly hand-edited) layout. */
  layout?: Layout | null
  /** The solver's original layout, for "Reset to solver result". */
  solverLayout?: Layout | null
  /** ISO time the file was written (informational). */
  savedAt?: string
}

export type ProjectInput = Omit<Project, 'version' | 'savedAt'> & { version?: typeof PROJECT_VERSION }

export type ParseResult = { ok: true; project: Project } | { ok: false; error: string }

export function serializeProject(p: ProjectInput, savedAt: Date = new Date()): string {
  const out: Record<string, unknown> = {
    app: PROJECT_APP,
    version: PROJECT_VERSION,
    savedAt: savedAt.toISOString(),
    name: p.name,
    piecesText: p.piecesText,
    stockText: p.stockText,
    settings: p.settings,
    rotationOverrides: p.rotationOverrides,
  }
  if (p.layout) out.layout = p.layout
  if (p.solverLayout) out.solverLayout = p.solverLayout
  return JSON.stringify(out, null, 2)
}

class Invalid extends Error {}

const fail = (msg: string): never => {
  throw new Invalid(msg)
}
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)

function str(o: Record<string, unknown>, k: string, where: string): string {
  if (typeof o[k] !== 'string') fail(`${where}: "${k}" must be text.`)
  return o[k] as string
}
function int(o: Record<string, unknown>, k: string, where: string, min = -Infinity, max = Infinity): number {
  const v = o[k]
  if (!isInt(v) || v < min)
    fail(`${where}: "${k}" must be a whole number${min > -Infinity ? ` ≥ ${min}` : ''}.`)
  if ((v as number) > max)
    fail(`${where}: "${k}" is too large (max ${max / UNITS_PER_MM} mm = ${max} in 0.1 mm units).`)
  return v as number
}
function bool(o: Record<string, unknown>, k: string, where: string): boolean {
  if (typeof o[k] !== 'boolean') fail(`${where}: "${k}" must be true or false.`)
  return o[k] as boolean
}

const ENUMS: Partial<Record<keyof Settings, readonly string[]>> = {
  sheetPriority: ['smallest-first', 'largest-first', 'listed'],
  partialCuts: ['off', 'stop', 'any'],
  sort: ['all', 'area', 'longest-side', 'perimeter', 'width-height', 'height-width', 'quantity', 'input'],
}

/** Largest sheet or piece side, 0.1 mm units (the parser's limit). */
const MAX_LEN = MAX_SIZE_MM * UNITS_PER_MM

/** A length setting: whole 0.1 mm units within [min, max] (min exclusive when `open`). */
interface LenRange {
  min: number
  max: number
  open?: boolean
}

/** Ranges as the Settings panel allows them (0.1 mm units). */
const LEN_RANGES: Partial<Record<keyof Settings, LenRange>> = {
  kerf: { min: 0, max: 100 * UNITS_PER_MM },
  edgeTrim: { min: 0, max: 1000 * UNITS_PER_MM },
  thickness: { min: 0, max: 1000 * UNITS_PER_MM, open: true },
  minStopCut: { min: 0, max: MAX_LEN, open: true },
}
const OFFCUT_RANGE: LenRange = { min: 0, max: MAX_LEN }
const MAX_WEIGHT = 100
const MAX_IMPROVE_MS = 60000

const lenOk = (v: unknown, r: LenRange): boolean =>
  isInt(v) && (r.open ? v > r.min : v >= r.min) && v <= r.max
const lenRangeText = (r: LenRange) =>
  `${r.open ? 'more than' : 'from'} ${r.min / UNITS_PER_MM} ${r.open ? 'and up to' : 'to'} ${r.max / UNITS_PER_MM} mm, in steps of 0.1 mm`

/** Own keys of a parsed JSON object, skipping "__proto__" (never copied anywhere). */
const ownEntries = (o: Record<string, unknown>) => Object.entries(o).filter(([k]) => k !== '__proto__')
const has = (o: Record<string, unknown>, k: string) => k !== '__proto__' && Object.hasOwn(o, k)

function parseSettings(v: unknown): Settings {
  if (!isObj(v)) return fail('"settings" must be an object.')
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS) as [keyof Settings, unknown][]) {
    if (!has(v, k)) continue
    const val = v[k]
    const where = `Setting "${k}"`
    const range = LEN_RANGES[k]
    if (k === 'thickness') {
      if (val !== null && !lenOk(val, range!)) fail(`${where} must be empty or ${lenRangeText(range!)}.`)
    } else if (range) {
      if (!lenOk(val, range)) fail(`${where} must be ${lenRangeText(range)}.`)
    } else if (ENUMS[k]) {
      if (typeof val !== 'string' || !ENUMS[k]!.includes(val))
        fail(`${where} must be one of ${ENUMS[k]!.join(', ')}.`)
    } else if (k === 'optionsShown') {
      if (!isInt(val) || val < 1 || val > 6) fail(`${where} must be a whole number from 1 to 6.`)
    } else if (k === 'improveMs') {
      if (!isInt(val) || val < 0 || val > MAX_IMPROVE_MS)
        fail(`${where} must be a whole number of ms from 0 to ${MAX_IMPROVE_MS}.`)
    } else if (typeof def === 'boolean') {
      if (typeof val !== 'boolean') fail(`${where} must be true or false.`)
    } else if (isObj(def)) {
      if (!isObj(val)) fail(`${where} must be an object.`)
      const merged: Record<string, unknown> = { ...def }
      for (const kk of Object.keys(def)) {
        if (!has(val as Record<string, unknown>, kk)) continue
        const x = (val as Record<string, unknown>)[kk]
        if (k === 'minOffcut') {
          if (!lenOk(x, OFFCUT_RANGE)) fail(`${where}: "${kk}" must be ${lenRangeText(OFFCUT_RANGE)}.`)
        } else if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > MAX_WEIGHT) {
          fail(`${where}: "${kk}" must be a number from 0 to ${MAX_WEIGHT}.`)
        }
        merged[kk] = x
      }
      out[k] = merged
      continue
    } else {
      fail(`${where} is not supported.`)
    }
    out[k] = val
  }
  return out as unknown as Settings
}

function parseRect(o: Record<string, unknown>, where: string, max: number) {
  return {
    x: int(o, 'x', where, 0, max),
    y: int(o, 'y', where, 0, max),
    w: int(o, 'w', where, 0, max),
    h: int(o, 'h', where, 0, max),
  }
}

function parseLayout(v: unknown, field: string): Layout {
  if (!isObj(v)) return fail(`"${field}" must be an object.`)
  if (!Array.isArray(v.sheets)) fail(`"${field}.sheets" must be a list.`)
  if (!Array.isArray(v.unplaced)) fail(`"${field}.unplaced" must be a list.`)
  const ids = new Set<string>()
  const sheets: Sheet[] = (v.sheets as unknown[]).map((s, i) => {
    const where = `${field}, sheet ${i + 1}`
    if (!isObj(s)) return fail(`${where} must be an object.`)
    const id = str(s, 'id', where)
    if (ids.has(id)) fail(`${where}: duplicate sheet id "${id}".`)
    ids.add(id)
    if (!Array.isArray(s.placements)) fail(`${where}: "placements" must be a list.`)
    const placements: Placement[] = (s.placements as unknown[]).map((p, j) => {
      const pw = `${where}, piece ${j + 1}`
      if (!isObj(p)) return fail(`${pw} must be an object.`)
      const out: Placement = {
        uid: str(p, 'uid', pw),
        pieceId: str(p, 'pieceId', pw),
        ...parseRect(p, pw, MAX_LEN),
        rotated: bool(p, 'rotated', pw),
      }
      if (p.locked !== undefined) out.locked = bool(p, 'locked', pw)
      return out
    })
    return {
      id,
      stockId: str(s, 'stockId', where),
      w: int(s, 'w', where, 1, MAX_LEN),
      h: int(s, 'h', where, 1, MAX_LEN),
      placements,
      // Never trusted (a hostile tree could be 20 000 levels deep): the app rebuilds it.
      cutTree: null,
    }
  })
  const unplaced: PieceInstance[] = (v.unplaced as unknown[]).map((u, i) => {
    const where = `${field}, unplaced ${i + 1}`
    if (!isObj(u)) return fail(`${where} must be an object.`)
    return { uid: str(u, 'uid', where), pieceId: str(u, 'pieceId', where) }
  })
  const algorithms = ['strip', 'guillotine', 'maxrects', 'skyline']
  if (typeof v.algorithm !== 'string' || !algorithms.includes(v.algorithm))
    fail(`"${field}.algorithm" must be one of ${algorithms.join(', ')}.`)
  const sorts = ENUMS.sort!.filter((s) => s !== 'all')
  if (typeof v.sort !== 'string' || !sorts.includes(v.sort))
    fail(`"${field}.sort" is not a known sort method.`)
  const layout: Layout = {
    sheets,
    unplaced,
    algorithm: v.algorithm as Layout['algorithm'],
    sort: v.sort as Layout['sort'],
    rotation: bool(v, 'rotation', field),
    blockGrouping: bool(v, 'blockGrouping', field),
  }
  if (isObj(v.score)) layout.score = v.score as unknown as Layout['score']
  return layout
}

export function parseProject(textContent: string): ParseResult {
  try {
    let data: unknown
    try {
      data = JSON.parse(textContent)
    } catch {
      return { ok: false, error: 'This file is not a project file (not valid JSON).' }
    }
    if (!isObj(data)) return { ok: false, error: 'This file is not a project file (expected a JSON object).' }
    if (data.app !== undefined && data.app !== PROJECT_APP)
      return { ok: false, error: `This JSON file belongs to another app ("${String(data.app)}").` }
    if (data.version === undefined) return { ok: false, error: 'Not a project file: "version" is missing.' }
    if (typeof data.version !== 'number') return { ok: false, error: '"version" must be a number.' }
    if (data.version > PROJECT_VERSION)
      return {
        ok: false,
        error: `This project was saved by a newer version of the app (file version ${data.version}, this app reads ${PROJECT_VERSION}). Update the app and try again.`,
      }
    if (data.version !== PROJECT_VERSION)
      return { ok: false, error: `Unsupported project file version ${data.version}.` }
    for (const k of ['piecesText', 'stockText', 'settings'])
      if (!(k in data)) return { ok: false, error: `Project file is incomplete: "${k}" is missing.` }

    const project: Project = {
      version: PROJECT_VERSION,
      name: data.name === undefined ? '' : str(data, 'name', 'Project'),
      piecesText: str(data, 'piecesText', 'Project'),
      stockText: str(data, 'stockText', 'Project'),
      settings: parseSettings(data.settings),
      rotationOverrides: {},
    }
    if (data.rotationOverrides !== undefined) {
      if (!isObj(data.rotationOverrides)) fail('"rotationOverrides" must be an object.')
      for (const [k, v] of ownEntries(data.rotationOverrides as Record<string, unknown>)) {
        if (typeof v !== 'boolean') fail(`Rotation override "${k}" must be true or false.`)
        project.rotationOverrides[k] = v as boolean
      }
    }
    if (data.layout !== undefined && data.layout !== null) project.layout = parseLayout(data.layout, 'layout')
    if (data.solverLayout !== undefined && data.solverLayout !== null)
      project.solverLayout = parseLayout(data.solverLayout, 'solverLayout')
    if (typeof data.savedAt === 'string') project.savedAt = data.savedAt
    return { ok: true, project }
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: `Project file is damaged: ${e.message}` }
    return {
      ok: false,
      error: `Could not read the project file: ${e instanceof Error ? e.message : String(e)}`,
    }
  }
}

const UID = /^(.*)#(0|[1-9]\d*)$/

/**
 * Check a loaded layout against the job it is shown with (the pieces and
 * stock parsed from the project's text). Returns a clear error, or null when
 * the layout belongs to this job. Overlaps and off-sheet pieces are left to
 * the editor's own check.
 */
export function checkProjectLayout(layout: Layout, pieces: Piece[], stock: SheetStock[]): string | null {
  const pieceById = new Map(pieces.map((p) => [p.id, p]))
  const stockById = new Map(stock.map((s) => [s.id, s]))
  const seen = new Set<string>()
  const perPiece = new Map<string, number>()
  const perStock = new Map<string, number>()
  const whole = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v)

  const instance = (inst: PieceInstance, where: string): string | null => {
    const piece = pieceById.get(inst.pieceId)
    if (!piece) return `${where} refers to an unknown piece "${inst.pieceId}" (not in the piece list).`
    const m = UID.exec(inst.uid)
    if (!m || m[1] !== inst.pieceId || Number(m[2]) >= piece.quantity)
      return `${where}: "${inst.uid}" is not a valid piece id (expected ${inst.pieceId}#0 to ${inst.pieceId}#${piece.quantity - 1}).`
    if (seen.has(inst.uid)) return `${where}: piece "${inst.uid}" appears more than once.`
    seen.add(inst.uid)
    const count = (perPiece.get(inst.pieceId) ?? 0) + 1
    perPiece.set(inst.pieceId, count)
    if (count > piece.quantity)
      return `${where}: more pieces "${inst.pieceId}" than its quantity (${piece.quantity}).`
    return null
  }

  for (const [i, sheet] of layout.sheets.entries()) {
    const where = `Sheet ${i + 1}`
    const st = stockById.get(sheet.stockId)
    if (!st) return `${where} uses an unknown sheet stock "${sheet.stockId}" (not in the sheet list).`
    if (!whole(sheet.w) || !whole(sheet.h)) return `${where}: the size must be whole numbers of 0.1 mm.`
    if (sheet.w !== st.w || sheet.h !== st.h) return `${where}: the size does not match its sheet stock.`
    const used = (perStock.get(st.id) ?? 0) + 1
    perStock.set(st.id, used)
    if (st.quantity !== null && used > st.quantity)
      return `The layout uses more sheets of stock "${st.id}" than are available (${st.quantity}).`
    for (const [j, p] of sheet.placements.entries()) {
      const pw = `${where}, piece ${j + 1}`
      if (![p.x, p.y, p.w, p.h].every(whole))
        return `${pw}: position and size must be whole numbers of 0.1 mm.`
      const err = instance(p, pw)
      if (err) return err
      const piece = pieceById.get(p.pieceId)!
      if (!((p.w === piece.w && p.h === piece.h) || (p.w === piece.h && p.h === piece.w)))
        return `${pw}: the placed size does not match piece "${p.pieceId}".`
    }
  }
  for (const [i, u] of layout.unplaced.entries()) {
    const err = instance(u, `Unplaced piece ${i + 1}`)
    if (err) return err
  }
  return null
}
