/**
 * Core data model for the Sheet Cutting Optimizer.
 *
 * Every other module builds against these types. Only the integrating session
 * edits this file, and only on purpose.
 *
 * Conventions
 * - All lengths are integers in 0.1 mm ("units"). The UI shows mm.
 * - x grows to the right, y grows downwards. A sheet occupies [0, w) × [0, h).
 * - Input "A x B" maps to w = A (x extent) and h = B (y extent).
 * - A cut at coordinate `at` removes the kerf band [at, at + kerf).
 */

/** A length in 0.1 mm units (always an integer). */
export type Len = number

/** Number of internal units per millimetre. */
export const UNITS_PER_MM = 10

export interface Rect {
  x: Len
  y: Len
  w: Len
  h: Len
}

/** One line of the required-pieces list: a size with a quantity. */
export interface Piece {
  /** Stable id of the size line, e.g. "p1". */
  id: string
  w: Len
  h: Len
  quantity: number
  label?: string
  /** Per-piece rotation override. undefined = follow Settings.allowRotation. */
  canRotate?: boolean
}

/** One line of the sheet inventory. */
export interface SheetStock {
  /** Stable id of the stock line, e.g. "s1". */
  id: string
  w: Len
  h: Len
  /** null = unlimited ("*"). */
  quantity: number | null
}

export type SortMethod =
  'area' | 'longest-side' | 'perimeter' | 'width-height' | 'height-width' | 'quantity' | 'input'

/** The user's sort choice: one method, or every method. */
export type SortChoice = SortMethod | 'all'

export type SheetPriority = 'smallest-first' | 'largest-first' | 'listed'

export type PartialCutLevel = 'off' | 'stop' | 'any'

export type AlgorithmId = 'strip' | 'guillotine' | 'maxrects' | 'skyline'

/** Weights of the score terms. Live in one object, editable under "Advanced". */
export interface ScoreWeights {
  utilization: number
  sheetsUsed: number
  cutCount: number
  grouping: number
  offcutQuality: number
  offcutPosition: number
  /** Cost per stop cut. */
  stopCut: number
  /** Cost per plunge cut. */
  plungeCut: number
}

export interface Settings {
  kerf: Len
  edgeTrim: Len
  allowRotation: boolean
  /** Only used to report volume. null = not given. */
  thickness: Len | null
  sheetPriority: SheetPriority
  /** Number of options shown, 1–6. */
  optionsShown: number
  /**
   * Sort used by a packer run. The portfolio sets a concrete method for each
   * run; a packer given 'all' uses 'area'.
   */
  sort: SortChoice
  /** Run the block grouping pass before placing. */
  blockGrouping: boolean
  partialCuts: PartialCutLevel
  /** Shortest allowed stop cut. */
  minStopCut: Len
  /** Leftover panels smaller than this (either orientation) are scrap. */
  minOffcut: { w: Len; h: Len }
  weights: ScoreWeights
  /** Time budget of the randomized improvement pass, ms. 0 = off. */
  improveMs: number
}

/** One physical piece to cut: a single unit of a Piece's quantity. */
export interface PieceInstance {
  /** Unique per instance, e.g. "p1#0". */
  uid: string
  pieceId: string
}

/** A piece instance placed on a sheet. w/h are as placed (after rotation). */
export interface Placement extends PieceInstance, Rect {
  rotated: boolean
  /** Locked by the user; "re-solve the rest" keeps it in place. */
  locked?: boolean
}

export type CutDirection = 'h' | 'v'

/**
 * Guillotine cut tree. A split node cuts its panel once, edge to edge.
 * 'v' = vertical cut at x = at; 'h' = horizontal cut at y = at.
 * children[0] is the panel before the cut, children[1] the panel after the
 * kerf. Leaves hold a placement uid, or none when they are leftover material.
 */
export type CutNode =
  | (Rect & { kind: 'leaf'; placementUid?: string })
  | (Rect & { kind: 'split'; dir: CutDirection; at: Len; children: [CutNode, CutNode] })

export type CutType = 'full' | 'stop' | 'plunge'

/** One cut as a line segment, as shown in the cut list and drawings. */
export interface CutSegment {
  /** 1-based position in cutting order. */
  order: number
  dir: CutDirection
  type: CutType
  /** Depth in the cut tree: 1 = first-level cut across the whole sheet. */
  level: number
  /** Start and end of the cut line (the kerf's leading edge). */
  x1: Len
  y1: Len
  x2: Len
  y2: Len
}

/** One physical sheet in a layout. */
export interface Sheet {
  /** Unique within the layout, e.g. "sheet-1". */
  id: string
  stockId: string
  w: Len
  h: Len
  placements: Placement[]
  /** The cut tree, or null when the layout is not guillotine-cuttable. */
  cutTree: CutNode | null
}

/** Raw score terms plus the weighted total. Higher total is better. */
export interface ScoreBreakdown {
  total: number
  /** Placed piece area ÷ area of sheets used, 0–1. */
  utilization: number
  sheetsUsed: number
  cutCount: number
  /** Share of pieces with an identical neighbour, 0–1. */
  grouping: number
  /** Largest leftover rectangle ÷ total leftover, 0–1. */
  offcutQuality: number
  /** Share of leftover area not touching a sheet edge, 0–1 (lower is better). */
  offcutPosition: number
  stopCuts: number
  plungeCuts: number
}

/** The result of one packer run. */
export interface Layout {
  sheets: Sheet[]
  unplaced: PieceInstance[]
  algorithm: AlgorithmId
  sort: SortMethod
  rotation: boolean
  blockGrouping: boolean
  score?: ScoreBreakdown
}

/** Every packing algorithm implements this. Pure: no UI, no side effects. */
export interface Packer {
  id: AlgorithmId
  pack(pieces: Piece[], stock: SheetStock[], settings: Settings): Layout
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  utilization: 1,
  sheetsUsed: 0.1,
  cutCount: 0.05,
  grouping: 0.05,
  offcutQuality: 0.05,
  offcutPosition: 0.05,
  stopCut: 0.03,
  plungeCut: 0.05,
}

export const DEFAULT_SETTINGS: Settings = {
  kerf: 3 * UNITS_PER_MM,
  edgeTrim: 0,
  allowRotation: true,
  thickness: null,
  sheetPriority: 'smallest-first',
  optionsShown: 3,
  sort: 'all',
  blockGrouping: true,
  partialCuts: 'off',
  minStopCut: 50 * UNITS_PER_MM,
  minOffcut: { w: 50 * UNITS_PER_MM, h: 50 * UNITS_PER_MM },
  weights: DEFAULT_WEIGHTS,
  improveMs: 2000,
}
