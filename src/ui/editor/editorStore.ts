/**
 * Editor state (Zustand): the layout being edited with undo/redo history, the
 * selection, and derived validity. Every action is validated: an edit that
 * would overlap or leave the sheet is rejected (or moved to the nearest free
 * spot on drop), so history only ever holds committed layouts.
 *
 * `createEditorStore()` makes an independent store (tests, several editors);
 * `editorStore` is the app-wide instance used by default, read with
 * `useEditorLayout()` / `useEditorValid()`.
 */
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { usableRect } from '../../cutTree'
import type { Layout, Len, Piece, Placement, Settings, SheetStock } from '../../types'
import { formatMm } from '../../units'
import {
  addSheet,
  applyMoves,
  canRotatePiece,
  layoutIssues,
  locate,
  lockedOnly,
  nonGuillotineSheets,
  placedSize,
  rebuildAllTrees,
  removeEmptySheet,
  setLocked,
  type Issue,
  type PieceMove,
} from './edit'
import { findFreeSpot, fixEdgeGaps, groupValid, resolveDrop, toGroup, type Member } from './geometry'
import {
  canRedo,
  canUndo,
  initHistory,
  pushHistory,
  redo,
  replacePresent,
  undo,
  type History,
} from './history'

export interface EditorContext {
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
}

export type DropOutcome = 'moved' | 'adjusted' | 'reverted' | 'noop'

export interface DropOptions {
  /** Snap distance in units (screen px ÷ scale). Never less than the kerf. */
  snapDist?: Len
  /** How far from the drop point to look for a free spot, in units. */
  searchDist?: Len
  /** Rotation of a single dropped piece (toggled with R while dragging). */
  rotated?: boolean
}

export interface EditorState {
  ctx: EditorContext
  pieceById: ReadonlyMap<string, Piece>
  /** The solver result the editor was loaded with ("Reset to solver result"). */
  original: Layout | null
  history: History<Layout | null>
  /** = history.present */
  layout: Layout | null
  /** Selected placement uids. */
  selection: string[]
  /** Pieces that overlap or leave the usable area. */
  issues: ReadonlyMap<string, Issue>
  /** No overlaps, nothing off the sheet. Export is blocked while false. */
  valid: boolean
  /** Sheets that can't be cut with straight full-length cuts. */
  nonGuillotine: string[]
  canUndo: boolean
  canRedo: boolean
  /** Last user-facing message (rejected edit, hint). */
  notice: string | null

  load(layout: Layout, ctx: EditorContext): void
  /** Pieces / stock / settings changed without a new solver result. Keeps history. */
  setContext(ctx: EditorContext): void
  select(uid: string, mode?: 'replace' | 'toggle' | 'add'): void
  setSelection(uids: string[]): void
  clearSelection(): void
  setNotice(notice: string | null): void
  /** Commit a layout as one undo step (no validation). */
  commit(next: Layout): void
  /** Move pieces (group keeps its shape) so their bounding box's top-left lands near `desired`. */
  drop(uids: string[], sheetId: string, desired: { x: Len; y: Len }, opts?: DropOptions): DropOutcome
  /** Rotate pieces 90° about their top-left corner. False if rejected. */
  rotate(uids?: string[]): boolean
  /** Move pieces by dx, dy units. False if rejected. */
  nudge(dx: Len, dy: Len, uids?: string[]): boolean
  /** Send pieces to the Unplaced tray. */
  toTray(uids?: string[]): void
  /** Put a tray piece in the first free spot (given sheet, or any sheet). */
  autoPlace(uid: string, sheetId?: string): boolean
  toggleLock(uids?: string[]): void
  addSheet(stockId: string): boolean
  removeSheet(sheetId: string): void
  undo(): void
  redo(): void
  reset(): void
  /** Layout with only locked pieces placed, for "Re-solve the rest". */
  lockedLayout(): Layout | null
}

export type EditorStore = StoreApi<EditorState>

const EMPTY_CTX: EditorContext = { pieces: [], stock: [], settings: undefined as unknown as Settings }

function derive(layout: Layout | null, settings: Settings | undefined) {
  if (!layout || !settings) return { issues: new Map<string, Issue>(), valid: true, nonGuillotine: [] }
  const issues = layoutIssues(layout, settings)
  return { issues, valid: issues.size === 0, nonGuillotine: nonGuillotineSheets(layout) }
}

const historyFlags = (h: History<Layout | null>) => ({ canUndo: canUndo(h), canRedo: canRedo(h) })

const pieceName = (p: Piece | undefined) =>
  p ? `${p.label ? `${p.label} ` : ''}${formatMm(p.w)} × ${formatMm(p.h)}` : 'piece'

export function createEditorStore(): EditorStore {
  return createStore<EditorState>()((set, get) => {
    /** Record a new layout as one undo step. */
    const commit = (next: Layout, notice: string | null = null) => {
      const s = get()
      if (next === s.layout) return
      const history = pushHistory(s.history, next)
      const placed = new Set(next.sheets.flatMap((sh) => sh.placements.map((p) => p.uid)))
      set({
        history,
        layout: next,
        ...historyFlags(history),
        ...derive(next, s.ctx.settings),
        selection: s.selection.filter((u) => placed.has(u)),
        notice,
      })
    }

    const goTo = (history: History<Layout | null>) => {
      const layout = history.present
      const placed = new Set(layout?.sheets.flatMap((sh) => sh.placements.map((p) => p.uid)) ?? [])
      set({
        history,
        layout,
        ...historyFlags(history),
        ...derive(layout, get().ctx.settings),
        selection: get().selection.filter((u) => placed.has(u)),
        notice: null,
      })
    }

    const sel = (uids?: string[]) => uids ?? get().selection

    /** Placements for uids (in uid order), skipping those not on a sheet. */
    const placementsOf = (uids: string[]) => {
      const layout = get().layout
      if (!layout) return []
      const out: { sheetIndex: number; p: Placement }[] = []
      for (const uid of uids) {
        const l = locate(layout, uid)
        if (l?.where === 'sheet') out.push({ sheetIndex: l.sheetIndex, p: l.placement })
      }
      return out
    }

    return {
      ctx: EMPTY_CTX,
      pieceById: new Map(),
      original: null,
      history: initHistory<Layout | null>(null),
      layout: null,
      selection: [],
      issues: new Map(),
      valid: true,
      nonGuillotine: [],
      canUndo: false,
      canRedo: false,
      notice: null,

      load(layout, ctx) {
        const history = initHistory<Layout | null>(layout)
        set({
          ctx,
          pieceById: new Map(ctx.pieces.map((p) => [p.id, p])),
          original: layout,
          history,
          layout,
          ...historyFlags(history),
          ...derive(layout, ctx.settings),
          selection: [],
          notice: null,
        })
      },

      setContext(ctx) {
        const s = get()
        const old = s.ctx.settings
        let history = s.history
        if (s.layout && old && (old.kerf !== ctx.settings.kerf || old.edgeTrim !== ctx.settings.edgeTrim))
          history = replacePresent(history, rebuildAllTrees(s.layout, ctx.settings))
        set({
          ctx,
          pieceById: new Map(ctx.pieces.map((p) => [p.id, p])),
          history,
          layout: history.present,
          ...derive(history.present, ctx.settings),
        })
      },

      select(uid, mode = 'replace') {
        const cur = get().selection
        if (mode === 'replace') set({ selection: [uid] })
        else if (mode === 'add') set({ selection: cur.includes(uid) ? cur : [...cur, uid] })
        else set({ selection: cur.includes(uid) ? cur.filter((u) => u !== uid) : [...cur, uid] })
      },
      setSelection: (selection) => set({ selection }),
      clearSelection: () => set({ selection: [] }),
      setNotice: (notice) => set({ notice }),
      commit: (next) => commit(next),

      drop(uids, sheetId, desired, opts = {}) {
        const s = get()
        const layout = s.layout
        if (!layout) return 'noop'
        const settings = s.ctx.settings
        const sheet = layout.sheets.find((q) => q.id === sheetId)
        if (!sheet || uids.length === 0) return 'noop'
        const moving = new Set(uids)

        // The group's current shape: placed pieces as they lie; tray pieces at the origin.
        const rects: { uid: string; x: Len; y: Len; w: Len; h: Len; rotated: boolean }[] = []
        for (const uid of uids) {
          const l = locate(layout, uid)
          if (!l) continue
          if (l.where === 'sheet') {
            if (l.placement.locked) {
              set({ notice: 'Locked pieces stay in place. Unlock them to move them.' })
              return 'reverted'
            }
            rects.push({ ...l.placement })
          } else {
            const piece = s.pieceById.get(l.instance.pieceId)
            if (!piece) continue
            rects.push({ uid, x: 0, y: 0, ...placedSize(piece, false), rotated: false })
          }
        }
        if (rects.length === 0) return 'noop'
        if (opts.rotated !== undefined && rects.length === 1 && opts.rotated !== rects[0].rotated) {
          const r = rects[0]
          const pid = locate(layout, r.uid)
          const pieceId = pid?.where === 'sheet' ? pid.placement.pieceId : pid?.instance.pieceId
          const piece = s.pieceById.get(pieceId ?? '')
          if (piece && canRotatePiece(piece, settings))
            rects[0] = { ...r, ...placedSize(piece, opts.rotated), rotated: opts.rotated }
        }
        const { members } = toGroup(rects)
        const obstacles = sheet.placements.filter((p) => !moving.has(p.uid))
        const area = usableRect(sheet, settings)
        const longSide = Math.max(...members.map((m) => Math.max(m.ox + m.w, m.oy + m.h)))
        const res = resolveDrop(
          members,
          desired,
          obstacles,
          area,
          settings.kerf,
          opts.snapDist ?? 0,
          opts.searchDist ?? longSide,
        )
        if (!res) {
          set({ notice: 'No room there: it would overlap another piece or leave the sheet. Moved back.' })
          return 'reverted'
        }
        const moves: PieceMove[] = rects.map((r, i) => ({
          uid: r.uid,
          to: { sheetId, x: res.at.x + members[i].ox, y: res.at.y + members[i].oy, rotated: r.rotated },
        }))
        const unchanged = moves.every((m) => {
          const l = locate(layout, m.uid)
          return (
            l?.where === 'sheet' &&
            m.to !== 'tray' &&
            layout.sheets[l.sheetIndex].id === m.to.sheetId &&
            l.placement.x === m.to.x &&
            l.placement.y === m.to.y &&
            l.placement.rotated === m.to.rotated
          )
        })
        if (unchanged) {
          if (!res.adjusted) return 'noop'
          set({ notice: 'No room there: it would overlap another piece. Moved back.' })
          return 'reverted'
        }
        commit(
          applyMoves(layout, moves, s.pieceById, settings),
          res.adjusted ? 'That spot was taken: moved to the nearest free spot.' : null,
        )
        return res.adjusted ? 'adjusted' : 'moved'
      },

      rotate(uids) {
        const s = get()
        const layout = s.layout
        if (!layout) return false
        const settings = s.ctx.settings
        const items = placementsOf(sel(uids))
        if (items.length === 0) return false
        const moves: PieceMove[] = []
        for (const { sheetIndex, p } of items) {
          const piece = s.pieceById.get(p.pieceId)
          if (!piece) continue
          if (p.locked) {
            set({ notice: 'Locked pieces stay in place. Unlock them to rotate them.' })
            return false
          }
          if (!canRotatePiece(piece, settings)) {
            set({
              notice: `Rotation is not allowed for ${pieceName(piece)} (rotation is off for this piece or in Settings).`,
            })
            return false
          }
          if (piece.w === piece.h) continue
          const sheet = layout.sheets[sheetIndex]
          const size = placedSize(piece, !p.rotated)
          const m: Member[] = [{ ox: 0, oy: 0, ...size }]
          const at = fixEdgeGaps(m, { x: p.x, y: p.y }, usableRect(sheet, settings), settings.kerf)
          moves.push({ uid: p.uid, to: { sheetId: sheet.id, ...at, rotated: !p.rotated } })
        }
        if (moves.length === 0) return false
        const next = applyMoves(layout, moves, s.pieceById, settings)
        if (!movedValid(next, moves, settings)) {
          set({ notice: 'Rotating there would overlap another piece or leave the sheet.' })
          return false
        }
        commit(next)
        return true
      },

      nudge(dx, dy, uids) {
        const s = get()
        const layout = s.layout
        if (!layout) return false
        const items = placementsOf(sel(uids))
        if (items.length === 0) return false
        if (items.some((i) => i.p.locked)) {
          set({ notice: 'Locked pieces stay in place. Unlock them to move them.' })
          return false
        }
        const moves: PieceMove[] = items.map(({ sheetIndex, p }) => ({
          uid: p.uid,
          to: { sheetId: layout.sheets[sheetIndex].id, x: p.x + dx, y: p.y + dy, rotated: p.rotated },
        }))
        const next = applyMoves(layout, moves, s.pieceById, s.ctx.settings)
        if (!movedValid(next, moves, s.ctx.settings)) {
          set({ notice: "Can't move further: it would overlap another piece or leave the sheet." })
          return false
        }
        commit(next)
        return true
      },

      toTray(uids) {
        const s = get()
        const layout = s.layout
        if (!layout) return
        const items = placementsOf(sel(uids))
        const free = items.filter((i) => !i.p.locked)
        if (free.length < items.length) set({ notice: 'Locked pieces stay in place. Unlock them first.' })
        if (free.length === 0) return
        commit(
          applyMoves(
            layout,
            free.map((i) => ({ uid: i.p.uid, to: 'tray' as const })),
            s.pieceById,
            s.ctx.settings,
          ),
        )
      },

      autoPlace(uid, sheetId) {
        const s = get()
        const layout = s.layout
        if (!layout) return false
        const settings = s.ctx.settings
        const l = locate(layout, uid)
        if (l?.where !== 'tray') return false
        const piece = s.pieceById.get(l.instance.pieceId)
        if (!piece) return false
        const orientations = canRotatePiece(piece, settings) && piece.w !== piece.h ? [false, true] : [false]
        for (const sheet of layout.sheets) {
          if (sheetId && sheet.id !== sheetId) continue
          for (const rotated of orientations) {
            const { w, h } = placedSize(piece, rotated)
            const at = findFreeSpot(w, h, sheet.placements, usableRect(sheet, settings), settings.kerf)
            if (at) {
              commit(
                applyMoves(
                  layout,
                  [{ uid, to: { sheetId: sheet.id, ...at, rotated } }],
                  s.pieceById,
                  settings,
                ),
              )
              return true
            }
          }
        }
        set({ notice: `No free spot for ${pieceName(piece)} on ${sheetId ? 'this sheet' : 'any sheet'}.` })
        return false
      },

      toggleLock(uids) {
        const s = get()
        if (!s.layout) return
        const items = placementsOf(sel(uids))
        if (items.length === 0) return
        const lock = !items.every((i) => i.p.locked)
        commit(setLocked(s.layout, new Set(items.map((i) => i.p.uid)), lock))
      },

      addSheet(stockId) {
        const s = get()
        if (!s.layout) return false
        const line = s.ctx.stock.find((q) => q.id === stockId)
        if (!line) return false
        const used = s.layout.sheets.filter((q) => q.stockId === stockId).length
        if (line.quantity !== null && used >= line.quantity) {
          set({ notice: `No more ${formatMm(line.w)} × ${formatMm(line.h)} sheets in stock.` })
          return false
        }
        commit(addSheet(s.layout, line, s.ctx.settings))
        return true
      },

      removeSheet(sheetId) {
        const s = get()
        if (!s.layout) return
        commit(removeEmptySheet(s.layout, sheetId))
      },

      undo: () => goTo(undo(get().history)),
      redo: () => goTo(redo(get().history)),

      reset() {
        const { original, layout } = get()
        if (original && layout !== original) commit(original)
      },

      lockedLayout() {
        const { layout, ctx } = get()
        return layout ? lockedOnly(layout, ctx.settings) : null
      },
    }
  })
}

/** Every moved piece that landed on a sheet is inside it and clear of all others. */
function movedValid(next: Layout, moves: readonly PieceMove[], settings: Settings): boolean {
  const moved = new Set(moves.filter((m) => m.to !== 'tray').map((m) => m.uid))
  for (const sheet of next.sheets) {
    const mine = sheet.placements.filter((p) => moved.has(p.uid))
    if (mine.length === 0) continue
    const others = sheet.placements.filter((p) => !moved.has(p.uid))
    const area = usableRect(sheet, settings)
    for (const p of mine) {
      if (!groupValid([{ ox: 0, oy: 0, w: p.w, h: p.h }], p, others, area, settings.kerf)) return false
      for (const q of mine)
        if (q !== p && !groupValid([{ ox: 0, oy: 0, w: p.w, h: p.h }], p, [q], area, settings.kerf))
          return false
    }
  }
  return true
}

/** The app-wide editor store. */
export const editorStore: EditorStore = createEditorStore()

export function useEditor<T>(selector: (s: EditorState) => T, store: EditorStore = editorStore): T {
  return useStore(store, selector)
}

/** The layout being edited (null before the editor is loaded). */
export const useEditorLayout = (store: EditorStore = editorStore) => useStore(store, (s) => s.layout)

/** False while pieces overlap or leave the sheet: export must be blocked. */
export const useEditorValid = (store: EditorStore = editorStore) => useStore(store, (s) => s.valid)

/** Ids of sheets that are not guillotine-cuttable. */
export const useEditorNonGuillotine = (store: EditorStore = editorStore) =>
  useStore(store, (s) => s.nonGuillotine)
