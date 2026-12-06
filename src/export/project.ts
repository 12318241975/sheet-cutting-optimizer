/**
 * Save / load a project as JSON (version 1). Parsing never throws: bad files
 * return a clear error. Settings missing in the file fall back to defaults
 * (so older files keep loading when settings are added); a present field of
 * the wrong type is an error.
 */
import {
  DEFAULT_SETTINGS,
  type CutNode,
  type Layout,
  type PieceInstance,
  type Placement,
  type Settings,
  type Sheet,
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
function int(o: Record<string, unknown>, k: string, where: string, min = -Infinity): number {
  const v = o[k]
  if (!isInt(v) || v < min)
    fail(`${where}: "${k}" must be a whole number${min > -Infinity ? ` ≥ ${min}` : ''}.`)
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

function parseSettings(v: unknown): Settings {
  if (!isObj(v)) return fail('"settings" must be an object.')
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS) as [keyof Settings, unknown][]) {
    if (!(k in v)) continue
    const val = v[k]
    const where = `Setting "${k}"`
    if (k === 'thickness') {
      if (val !== null && !(isInt(val) && val > 0)) fail(`${where} must be empty or a positive whole number.`)
    } else if (ENUMS[k]) {
      if (typeof val !== 'string' || !ENUMS[k]!.includes(val))
        fail(`${where} must be one of ${ENUMS[k]!.join(', ')}.`)
    } else if (typeof def === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) fail(`${where} must be a number ≥ 0.`)
      if ((k === 'kerf' || k === 'edgeTrim' || k === 'minStopCut') && !Number.isInteger(val))
        fail(`${where} must be a whole number of 0.1 mm.`)
    } else if (typeof def === 'boolean') {
      if (typeof val !== 'boolean') fail(`${where} must be true or false.`)
    } else if (isObj(def)) {
      if (!isObj(val)) fail(`${where} must be an object.`)
      const merged: Record<string, unknown> = { ...def }
      for (const [kk, dv] of Object.entries(def)) {
        if (!(kk in (val as object))) continue
        const x = (val as Record<string, unknown>)[kk]
        if (typeof x !== typeof dv || (typeof x === 'number' && !Number.isFinite(x)))
          fail(`${where}: "${kk}" must be a number.`)
        merged[kk] = x
      }
      out[k] = merged
      continue
    }
    out[k] = val
  }
  return out as unknown as Settings
}

function parseRect(o: Record<string, unknown>, where: string) {
  return {
    x: int(o, 'x', where, 0),
    y: int(o, 'y', where, 0),
    w: int(o, 'w', where, 0),
    h: int(o, 'h', where, 0),
  }
}

/** Validate a cut tree iteratively (deep trees must not overflow the stack). */
function parseTree(v: unknown, where: string): CutNode {
  const root = { value: v as unknown }
  const stack: { value: unknown; path: string; set: (n: CutNode) => void }[] = []
  let result: CutNode | null = null
  stack.push({ value: root.value, path: where, set: (n) => (result = n) })
  let count = 0
  while (stack.length) {
    const { value, path, set } = stack.pop()!
    if (++count > 1_000_000) fail(`${where}: cut tree is too large.`)
    if (!isObj(value)) fail(`${path}: cut tree node must be an object.`)
    const o = value as Record<string, unknown>
    const r = parseRect(o, path)
    if (o.kind === 'leaf') {
      if (o.placementUid !== undefined && typeof o.placementUid !== 'string')
        fail(`${path}: "placementUid" must be text.`)
      set(
        o.placementUid === undefined
          ? { kind: 'leaf', ...r }
          : { kind: 'leaf', ...r, placementUid: o.placementUid as string },
      )
    } else if (o.kind === 'split') {
      if (o.dir !== 'h' && o.dir !== 'v') fail(`${path}: "dir" must be "h" or "v".`)
      const at = int(o, 'at', path, 0)
      if (!Array.isArray(o.children) || o.children.length !== 2)
        fail(`${path}: a split needs exactly 2 children.`)
      const node = {
        kind: 'split' as const,
        ...r,
        dir: o.dir as 'h' | 'v',
        at,
        children: [null, null] as unknown as [CutNode, CutNode],
      }
      set(node)
      const ch = o.children as unknown[]
      stack.push({ value: ch[0], path: `${path}.0`, set: (n) => (node.children[0] = n) })
      stack.push({ value: ch[1], path: `${path}.1`, set: (n) => (node.children[1] = n) })
    } else fail(`${path}: "kind" must be "leaf" or "split".`)
  }
  return result!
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
        ...parseRect(p, pw),
        rotated: bool(p, 'rotated', pw),
      }
      if (p.locked !== undefined) out.locked = bool(p, 'locked', pw)
      return out
    })
    return {
      id,
      stockId: str(s, 'stockId', where),
      w: int(s, 'w', where, 1),
      h: int(s, 'h', where, 1),
      placements,
      cutTree:
        s.cutTree === null || s.cutTree === undefined ? null : parseTree(s.cutTree, `${where}, cut tree`),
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
      for (const [k, v] of Object.entries(data.rotationOverrides as Record<string, unknown>)) {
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
