/**
 * Manual layout editor: every sheet drawn to scale, drag to move (mouse and
 * touch), R / double-click to rotate, snapping with kerf, Unplaced tray,
 * multi-select, undo/redo, live stats and the guillotine check.
 *
 * State lives in an editor store (editorStore.ts). A drag is kept in a ref and
 * a small piece of local state for the preview; the store (and with it stats
 * and cut trees) only changes on drop.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { sheetSegments, usableRect } from '../../cutTree'
import { pieceStyles } from '../../pieceStyle'
import { layoutStats } from '../../solver/stats'
import type { Layout, Piece, Rect, Settings, SheetStock } from '../../types'
import { formatMm } from '../../units'
import { canRotatePiece, locate, placedSize } from './edit'
import { EditorSheet, type SheetPreview } from './EditorSheet'
import { editorStore, useEditor, type EditorStore } from './editorStore'
import { groupRects, groupValid, snapGroup, toGroup, type Member, type Point } from './geometry'
import './sheetView.css'
import './editor.css'

export interface LayoutEditorProps {
  /** The solver result to edit. A new object reloads the editor and clears history. */
  initialLayout: Layout
  /**
   * An edited version of `initialLayout` to restore on load (a saved project,
   * or edits made before switching options). Applied as one undo step, so
   * Undo / Reset return to `initialLayout`.
   */
  initialEdited?: Layout | null
  pieces: Piece[]
  stock: SheetStock[]
  settings: Settings
  /** Called after every committed change (and once on load). */
  onLayoutChange?(layout: Layout, valid: boolean): void
  /** Offered when partial cuts are off and a sheet is no longer guillotine-cuttable. */
  onSwitchPartialCuts?(): void
  /**
   * Milestone 6 hook: "Re-solve the rest". Receives the layout with only the
   * locked pieces placed (all others in `unplaced`). The button shows only
   * when this is given.
   */
  onResolveRest?(locked: Layout): void
  /** Defaults to the app-wide `editorStore`. */
  store?: EditorStore
}

/** Snap distance in screen pixels. */
const SNAP_PX = 8
/** Pointer travel before a press becomes a drag. */
const DRAG_START_PX = 4
/** How far (screen px) a drop may be moved to the nearest free spot, at least. */
const SEARCH_PX = 40
const MIN_ZOOM = 0.1
const MAX_ZOOM = 12

const pct = (x: number) => `${(x * 100).toFixed(1)}%`

interface DragMember extends Member {
  uid: string
  pieceId: string
}

type Session =
  | {
      kind: 'pieces'
      pointerId: number
      start: Point
      started: boolean
      uids: string[]
      members: DragMember[]
      /** Pointer position relative to the group origin, in units. */
      grab: Point
      fromSheet: string | null
      rotated: boolean
      canRotate: boolean
      /** Piece pressed, and whether the press toggled the selection. */
      pressed: string
      additive: boolean
      lastClient: Point
    }
  | { kind: 'pan'; pointerId: number; start: Point; started: boolean; scroll: Point }
  | {
      kind: 'box'
      pointerId: number
      start: Point
      started: boolean
      sheetId: string
      from: Point
      additive: boolean
      /** Piece under the pointer at the start (Shift-click on it toggles it). */
      pressed: string | null
    }

interface DragView {
  uids: ReadonlySet<string>
  members: DragMember[]
  grab: Point
  client: Point
  over: { sheetId: string; desired: Point; at: Point; valid: boolean } | 'tray' | null
}

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'])

/** True while the user is typing (text fields), so editor keys stay out of the way. */
function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false
  if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true
  return t instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(t.type)
}

const closestAttr = (t: EventTarget | null, attr: string): Element | null =>
  t instanceof Element ? t.closest(`[${attr}]`) : null

export function LayoutEditor({
  initialLayout,
  initialEdited,
  pieces,
  stock,
  settings,
  onLayoutChange,
  onSwitchPartialCuts,
  onResolveRest,
  store = editorStore,
}: LayoutEditorProps) {
  // Load the solver result (or just refresh the context if it is the same one).
  useLayoutEffect(() => {
    const st = store.getState()
    const ctx = { pieces, stock, settings }
    if (st.original !== initialLayout) {
      st.load(initialLayout, ctx)
      if (initialEdited && initialEdited !== initialLayout) st.commit(initialEdited)
    } else st.setContext(ctx)
    // initialEdited is only read when a new initialLayout loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialLayout, pieces, stock, settings, store])

  const ready = useEditor((s) => s.original === initialLayout, store)
  const layout = useEditor((s) => s.layout, store)
  const selection = useEditor((s) => s.selection, store)
  const issues = useEditor((s) => s.issues, store)
  const valid = useEditor((s) => s.valid, store)
  const nonGuillotine = useEditor((s) => s.nonGuillotine, store)
  const canUndo = useEditor((s) => s.canUndo, store)
  const canRedo = useEditor((s) => s.canRedo, store)
  const notice = useEditor((s) => s.notice, store)
  const pieceById = useEditor((s) => s.pieceById, store)
  const isOriginal = useEditor((s) => s.layout === s.original, store)

  // Report committed changes.
  const onChangeRef = useRef(onLayoutChange)
  useEffect(() => {
    onChangeRef.current = onLayoutChange
  })
  useEffect(() => {
    if (ready && layout) onChangeRef.current?.(layout, valid)
  }, [ready, layout, valid])

  const styles = useMemo(() => pieceStyles(pieces), [pieces])
  const selectedSet = useMemo(() => new Set(selection), [selection])
  const stats = useMemo(() => (layout ? layoutStats(layout, settings) : null), [layout, settings])
  // Stop / plunge cuts from the same segments the score and the cutting sheets use.
  const partial = useMemo(() => {
    const out = { stop: 0, plunge: 0, shortStops: 0 }
    for (const sheet of layout?.sheets ?? []) {
      if (sheet.placements.length === 0) continue
      const seg = sheetSegments(sheet, settings)
      out.stop += seg.stop
      out.plunge += seg.plunge
      out.shortStops += seg.shortStops
    }
    return out
  }, [layout, settings])
  const [boxMode, setBoxMode] = useState(false)
  // While Shift is held the canvas is in box-select mode (crosshair everywhere).
  const [shiftHeld, setShiftHeld] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => setShiftHeld(e.shiftKey)
    const onBlur = () => setShiftHeld(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // ---- Zoom ---------------------------------------------------------------
  const canvasRef = useRef<HTMLDivElement>(null)
  const trayRef = useRef<HTMLDivElement>(null)
  const svgEls = useRef(new Map<string, SVGSVGElement>())
  const [viewport, setViewport] = useState({ w: 900, h: 600 })
  const [zoom, setZoom] = useState(1)
  const zoomAnchor = useRef<{ mx: number; my: number; ratio: number } | null>(null)

  useLayoutEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const measure = () => {
      if (el.clientWidth > 0) setViewport({ w: el.clientWidth, h: el.clientHeight || 600 })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ready])

  const sheetsForFit = layout?.sheets ?? initialLayout.sheets
  const maxW = Math.max(1, ...sheetsForFit.map((s) => s.w))
  const maxH = Math.max(1, ...sheetsForFit.map((s) => s.h))
  // "Fit": the largest sheet fits the canvas (caption and padding allowed for).
  const fit = Math.max(0.005, Math.min((viewport.w - 40) / maxW, (viewport.h - 70) / maxH))
  const scale = fit * zoom

  const zoomBy = useCallback((factor: number, client?: Point) => {
    const el = canvasRef.current
    setZoom((z) => {
      const nz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor))
      if (el && nz !== z) {
        const r = el.getBoundingClientRect()
        const mx = client ? client.x - r.left : el.clientWidth / 2
        const my = client ? client.y - r.top : el.clientHeight / 2
        zoomAnchor.current = { mx, my, ratio: nz / z }
      }
      return nz
    })
  }, [])

  // Keep the point under the cursor in place after zooming.
  useLayoutEffect(() => {
    const a = zoomAnchor.current
    const el = canvasRef.current
    if (!a || !el) return
    zoomAnchor.current = null
    el.scrollLeft = (el.scrollLeft + a.mx) * a.ratio - a.mx
    el.scrollTop = (el.scrollTop + a.my) * a.ratio - a.my
  }, [zoom])

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms; plain wheel scrolls.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      zoomBy(Math.exp(-e.deltaY * 0.0015), { x: e.clientX, y: e.clientY })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomBy, ready])

  // ---- Drag sessions ----------------------------------------------------------
  const session = useRef<Session | null>(null)
  const [drag, setDrag] = useState<DragView | null>(null)
  const [box, setBox] = useState<{ sheetId: string; rect: Rect } | null>(null)
  const spaceHeld = useRef(false)
  const live = useRef({ scale, settings, store })
  useLayoutEffect(() => {
    live.current = { scale, settings, store }
  })

  const svgRef = useCallback((sheetId: string, el: SVGSVGElement | null) => {
    if (el) svgEls.current.set(sheetId, el)
    else svgEls.current.delete(sheetId)
  }, [])

  /** What is under a client point: the tray, a sheet (with unit coords) or nothing. */
  const hitTest = useCallback((c: Point): 'tray' | { sheetId: string; u: Point } | null => {
    const within = (r: DOMRect) => c.x >= r.left && c.x <= r.right && c.y >= r.top && c.y <= r.bottom
    const tray = trayRef.current?.getBoundingClientRect()
    if (tray && within(tray)) return 'tray'
    const canvas = canvasRef.current?.getBoundingClientRect()
    if (canvas && !within(canvas)) return null
    const s = live.current.scale
    for (const [sheetId, el] of svgEls.current) {
      const r = el.getBoundingClientRect()
      if (within(r)) return { sheetId, u: { x: (c.x - r.left) / s, y: (c.y - r.top) / s } }
    }
    return null
  }, [])

  /** Unit coords on a given sheet (even outside it). */
  const toSheet = useCallback((sheetId: string, c: Point): Point | null => {
    const el = svgEls.current.get(sheetId)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const s = live.current.scale
    return { x: (c.x - r.left) / s, y: (c.y - r.top) / s }
  }, [])

  const computeDragView = useCallback(
    (s: Extract<Session, { kind: 'pieces' }>, c: Point): DragView => {
      const { settings: st, scale: sc, store: str } = live.current
      const hit = hitTest(c)
      const base = { uids: new Set(s.uids), members: s.members, grab: s.grab, client: c }
      if (hit === 'tray') return { ...base, over: 'tray' }
      const layoutNow = str.getState().layout
      const sheet = hit && layoutNow?.sheets.find((q) => q.id === hit.sheetId)
      if (!hit || !sheet) return { ...base, over: null }
      const moving = new Set(s.uids)
      const obstacles = sheet.placements.filter((p) => !moving.has(p.uid))
      const area = usableRect(sheet, st)
      const desired = { x: hit.u.x - s.grab.x, y: hit.u.y - s.grab.y }
      const at = snapGroup(s.members, desired, obstacles, area, st.kerf, SNAP_PX / sc)
      const ok = groupValid(s.members, at, obstacles, area, st.kerf)
      return { ...base, over: { sheetId: sheet.id, desired, at, valid: ok } }
    },
    [hitTest],
  )

  const cancelSession = useCallback(() => {
    session.current = null
    setDrag(null)
    setBox(null)
  }, [])

  /** R while dragging a single piece rotates it. */
  const rotateDrag = useCallback(() => {
    const s = session.current
    if (!s || s.kind !== 'pieces' || !s.started || s.members.length !== 1) return false
    const str = live.current.store
    if (!s.canRotate) {
      str
        .getState()
        .setNotice('Rotation is not allowed for this piece (rotation is off for it or in Settings).')
      return true
    }
    const m = s.members[0]
    s.members = [{ ...m, w: m.h, h: m.w }]
    s.grab = { x: s.grab.y, y: s.grab.x }
    s.rotated = !s.rotated
    setDrag(computeDragView(s, s.lastClient))
    return true
  }, [computeDragView])

  // Window-level pointer handlers so a drag can cross sheets and the tray.
  useEffect(() => {
    let frame = 0
    let pending: PointerEvent | null = null

    const process = () => {
      frame = 0
      const e = pending
      pending = null
      const s = session.current
      if (!e || !s) return
      const c = { x: e.clientX, y: e.clientY }
      if (!s.started) {
        if (Math.hypot(c.x - s.start.x, c.y - s.start.y) < DRAG_START_PX) return
        s.started = true
        if (s.kind === 'pieces') {
          const lay = live.current.store.getState().layout
          const locked = s.uids.some((u) => {
            const l = lay && locate(lay, u)
            return l?.where === 'sheet' && l.placement.locked
          })
          if (locked) {
            live.current.store
              .getState()
              .setNotice('Locked pieces stay in place. Unlock them (L) to move them.')
            cancelSession()
            return
          }
        }
      }
      if (s.kind === 'pan') {
        const el = canvasRef.current
        if (el) {
          el.scrollLeft = s.scroll.x - (c.x - s.start.x)
          el.scrollTop = s.scroll.y - (c.y - s.start.y)
        }
      } else if (s.kind === 'box') {
        const p = toSheet(s.sheetId, c)
        if (p)
          setBox({
            sheetId: s.sheetId,
            rect: {
              x: Math.min(p.x, s.from.x),
              y: Math.min(p.y, s.from.y),
              w: Math.abs(p.x - s.from.x),
              h: Math.abs(p.y - s.from.y),
            },
          })
      } else {
        s.lastClient = c
        setDrag(computeDragView(s, c))
      }
    }

    const onMove = (e: PointerEvent) => {
      const s = session.current
      if (!s || e.pointerId !== s.pointerId) return
      pending = e
      if (!frame) frame = requestAnimationFrame(process)
    }

    const onUp = (e: PointerEvent) => {
      const s = session.current
      if (!s || e.pointerId !== s.pointerId) return
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      if (pending) {
        process()
      }
      const str = live.current.store.getState()
      const c = { x: e.clientX, y: e.clientY }
      const cur = session.current
      session.current = null
      if (!cur) return
      if (cur.kind === 'pan') {
        if (!cur.started) str.clearSelection()
      } else if (cur.kind === 'box') {
        const p = toSheet(cur.sheetId, c)
        const lay = str.layout
        const sheet = lay?.sheets.find((q) => q.id === cur.sheetId)
        if (cur.started && p && sheet) {
          const r = {
            x: Math.min(p.x, cur.from.x),
            y: Math.min(p.y, cur.from.y),
            w: Math.abs(p.x - cur.from.x),
            h: Math.abs(p.y - cur.from.y),
          }
          const hits = sheet.placements
            .filter((q) => q.x < r.x + r.w && q.x + q.w > r.x && q.y < r.y + r.h && q.y + q.h > r.y)
            .map((q) => q.uid)
          str.setSelection(cur.additive ? [...new Set([...str.selection, ...hits])] : hits)
        } else if (cur.pressed) str.select(cur.pressed, 'toggle')
        else if (!cur.additive) str.clearSelection()
        setBox(null)
      } else {
        if (!cur.started) {
          // A click: plain click on a piece of a multi-selection selects just it.
          if (!cur.additive && cur.fromSheet !== null) str.select(cur.pressed, 'replace')
        } else {
          const view = computeDragView(cur, c)
          const sc = live.current.scale
          if (view.over === 'tray') {
            if (cur.fromSheet !== null) str.toTray(cur.uids)
          } else if (view.over) {
            const longSide = Math.max(...cur.members.map((m) => Math.max(m.ox + m.w, m.oy + m.h)))
            const outcome = str.drop(cur.uids, view.over.sheetId, view.over.desired, {
              snapDist: SNAP_PX / sc,
              searchDist: Math.max(longSide, SEARCH_PX / sc),
              rotated: cur.members.length === 1 ? cur.rotated : undefined,
            })
            if (outcome !== 'reverted' && cur.fromSheet === null) {
              const placed = live.current.store.getState()
              placed.setSelection(cur.uids.filter((u) => locate(placed.layout!, u)?.where === 'sheet'))
            }
          }
        }
        setDrag(null)
      }
    }

    const onCancel = (e: PointerEvent) => {
      const s = session.current
      if (!s || e.pointerId !== s.pointerId) return
      cancelSession()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [computeDragView, cancelSession, toSheet])

  // ---- Pointer down on the canvas (pieces, empty space) ----------------------
  const onCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (session.current || !layout) return
    const c = { x: e.clientX, y: e.clientY }
    const pieceEl = closestAttr(e.target, 'data-uid')
    const st = store.getState()
    // Shift always box-selects, even when it starts on a piece.
    if (pieceEl && e.button === 0 && !spaceHeld.current && !e.shiftKey) {
      e.preventDefault()
      ;(pieceEl as HTMLElement | SVGElement).focus?.({ preventScroll: true })
      const uid = pieceEl.getAttribute('data-uid')!
      const additive = e.shiftKey || e.ctrlKey || e.metaKey
      let selected = st.selection
      if (additive) {
        st.select(uid, 'toggle')
        selected = store.getState().selection
        if (!selected.includes(uid)) return
      } else if (!selected.includes(uid)) {
        st.select(uid, 'replace')
        selected = [uid]
      }
      const loc = locate(layout, uid)
      if (loc?.where !== 'sheet') return
      const sheet = layout.sheets[loc.sheetIndex]
      const chosen = new Set(selected)
      const group = sheet.placements.filter((p) => chosen.has(p.uid))
      const { members, origin } = toGroup(group)
      const u = toSheet(sheet.id, c) ?? origin
      const piece = pieceById.get(loc.placement.pieceId)
      session.current = {
        kind: 'pieces',
        pointerId: e.pointerId,
        start: c,
        started: false,
        uids: group.map((p) => p.uid),
        members: members.map((m, i) => ({ ...m, uid: group[i].uid, pieceId: group[i].pieceId })),
        grab: { x: u.x - origin.x, y: u.y - origin.y },
        fromSheet: sheet.id,
        rotated: loc.placement.rotated,
        canRotate: group.length === 1 && canRotatePiece(piece, settings),
        pressed: uid,
        additive,
        lastClient: c,
      }
      return
    }
    // Empty space: rubber-band with Shift (or box-select mode), otherwise pan.
    const sheetEl = closestAttr(e.target, 'data-sheet')
    if (sheetEl && e.button === 0 && !spaceHeld.current && (e.shiftKey || boxMode)) {
      const sheetId = sheetEl.getAttribute('data-sheet')!
      const from = toSheet(sheetId, c)
      if (!from) return
      e.preventDefault()
      session.current = {
        kind: 'box',
        pointerId: e.pointerId,
        start: c,
        started: false,
        sheetId,
        from,
        additive: e.shiftKey || e.ctrlKey || e.metaKey,
        pressed: pieceEl?.getAttribute('data-uid') ?? null,
      }
      return
    }
    if (e.button === 0 || e.button === 1) {
      const el = canvasRef.current
      if (!el) return
      e.preventDefault()
      session.current = {
        kind: 'pan',
        pointerId: e.pointerId,
        start: c,
        started: false,
        scroll: { x: el.scrollLeft, y: el.scrollTop },
      }
    }
  }

  /** Start dragging a piece out of the Unplaced tray. */
  const onTrayPointerDown = (e: ReactPointerEvent<HTMLElement>, uid: string, piece: Piece) => {
    if (session.current || e.button !== 0) return
    if (closestAttr(e.target, 'data-no-drag')) return
    e.preventDefault()
    const { w, h } = placedSize(piece, false)
    const c = { x: e.clientX, y: e.clientY }
    session.current = {
      kind: 'pieces',
      pointerId: e.pointerId,
      start: c,
      started: false,
      uids: [uid],
      members: [{ ox: 0, oy: 0, w, h, uid, pieceId: piece.id }],
      grab: { x: w / 2, y: h / 2 },
      fromSheet: null,
      rotated: false,
      canRotate: canRotatePiece(piece, settings) && piece.w !== piece.h,
      pressed: uid,
      additive: false,
      lastClient: c,
    }
  }

  const onCanvasDoubleClick = (e: ReactMouseEvent) => {
    const el = closestAttr(e.target, 'data-uid')
    if (el) store.getState().rotate([el.getAttribute('data-uid')!])
  }

  const onCanvasKeyDown = (e: ReactKeyboardEvent) => {
    const el = closestAttr(e.target, 'data-uid')
    if (!el || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    store
      .getState()
      .select(el.getAttribute('data-uid')!, e.shiftKey || e.ctrlKey || e.metaKey ? 'toggle' : 'replace')
  }

  // ---- Keyboard shortcuts -------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      const st = store.getState()
      if (!st.layout) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key
      if (mod && !e.altKey && (k === 'z' || k === 'Z')) {
        e.preventDefault()
        if (e.shiftKey) st.redo()
        else st.undo()
        return
      }
      if (mod && !e.altKey && (k === 'y' || k === 'Y')) {
        e.preventDefault()
        st.redo()
        return
      }
      if (mod || e.altKey || e.defaultPrevented) return
      const hasSel = st.selection.length > 0
      if (k === 'r' || k === 'R') {
        if (rotateDrag()) e.preventDefault()
        else if (hasSel) {
          e.preventDefault()
          st.rotate()
        }
      } else if ((k === 'Delete' || k === 'Backspace') && hasSel && !session.current) {
        e.preventDefault()
        st.toTray()
      } else if (k.startsWith('Arrow') && hasSel && !session.current) {
        e.preventDefault()
        const step = e.shiftKey ? 100 : 10 // 10 mm / 1 mm
        const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0
        const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0
        st.nudge(dx, dy)
      } else if ((k === 'l' || k === 'L') && hasSel) {
        e.preventDefault()
        st.toggleLock()
      } else if (k === 'Escape') {
        if (session.current) cancelSession()
        else st.clearSelection()
      } else if (k === ' ') {
        const t = e.target
        if (t instanceof HTMLButtonElement || closestAttr(t, 'data-uid')) return
        spaceHeld.current = true
        canvasRef.current?.classList.add('space-pan')
        e.preventDefault()
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        spaceHeld.current = false
        canvasRef.current?.classList.remove('space-pan')
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [store, rotateDrag, cancelSession])

  // ---- Render -------------------------------------------------------------------
  const [addStockId, setAddStockId] = useState('')
  if (!ready || !layout || !stats) return null
  const partialProblems: string[] = []
  if (partial.shortStops > 0)
    partialProblems.push(
      `${partial.shortStops} stop cut${partial.shortStops > 1 ? 's are' : ' is'} shorter than the ${formatMm(settings.minStopCut)} mm minimum.`,
    )
  if (settings.partialCuts === 'stop' && partial.plunge > 0)
    partialProblems.push('Plunge cuts are only allowed with partial cuts set to Any.')

  const st = store.getState()
  const unplacedGroups = new Map<string, string[]>()
  for (const u of layout.unplaced)
    unplacedGroups.set(u.pieceId, [...(unplacedGroups.get(u.pieceId) ?? []), u.uid])
  const usable = stats.sheets.flatMap((s) => s.leftovers.filter((o) => !o.scrap))
  const usableArea = usable.reduce((a, o) => a + o.w * o.h, 0)
  const lockedCount = layout.sheets.reduce((n, s) => n + s.placements.filter((p) => p.locked).length, 0)
  const dragUids = drag?.uids ?? null
  const overSheet = drag && drag.over && drag.over !== 'tray' ? drag.over : null
  const offSheetGhost = drag && !overSheet
  const sheetNo = (id: string) => layout.sheets.findIndex((s) => s.id === id) + 1
  const usedOf = (stockId: string) => layout.sheets.filter((s) => s.stockId === stockId).length
  const addable = stock.filter((s) => s.quantity === null || usedOf(s.id) < s.quantity)
  const addChoice = addable.some((s) => s.id === addStockId) ? addStockId : (addable[0]?.id ?? '')

  return (
    <section className="layout-editor" aria-label="Layout editor">
      <div className="editor-toolbar" role="toolbar" aria-label="Editor tools">
        <div className="tool-group">
          <button type="button" onClick={() => st.undo()} disabled={!canUndo} title="Undo (Ctrl+Z)">
            Undo
          </button>
          <button
            type="button"
            onClick={() => st.redo()}
            disabled={!canRedo}
            title="Redo (Ctrl+Shift+Z or Ctrl+Y)"
          >
            Redo
          </button>
          <button type="button" onClick={() => st.reset()} disabled={isOriginal}>
            Reset to solver result
          </button>
        </div>
        <div className="tool-group">
          <button
            type="button"
            onClick={() => st.rotate()}
            disabled={selection.length === 0}
            title="Rotate 90° (R)"
          >
            Rotate
          </button>
          <button
            type="button"
            onClick={() => st.toTray()}
            disabled={selection.length === 0}
            title="Send to Unplaced (Delete)"
          >
            To tray
          </button>
          <button
            type="button"
            onClick={() => st.toggleLock()}
            disabled={selection.length === 0}
            title="Lock (L)"
          >
            Lock / unlock
          </button>
          <button
            type="button"
            aria-pressed={boxMode}
            onClick={() => setBoxMode((b) => !b)}
            title="Drag on empty space to select a box of pieces (or hold Shift)"
          >
            Box select
          </button>
          {onResolveRest && (
            <button
              type="button"
              onClick={() => {
                const l = st.lockedLayout()
                if (l) onResolveRest(l)
              }}
              title="Keep locked pieces, re-solve everything else"
            >
              Re-solve the rest{lockedCount > 0 ? ` (${lockedCount} locked)` : ''}
            </button>
          )}
        </div>
        <div className="tool-group">
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.25)}
            title="Zoom out (Ctrl+wheel)"
            aria-label="Zoom out"
          >
            −
          </button>
          <span className="zoom-level">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => zoomBy(1.25)}
            title="Zoom in (Ctrl+wheel)"
            aria-label="Zoom in"
          >
            +
          </button>
          <button type="button" onClick={() => setZoom(1)}>
            Fit
          </button>
        </div>
      </div>

      <dl className="editor-stats" aria-live="polite">
        <div>
          <dt>Utilization</dt>
          <dd>{pct(stats.utilization)}</dd>
        </div>
        <div>
          <dt>Sheets used</dt>
          <dd>{stats.sheetsUsed}</dd>
        </div>
        <div>
          <dt>Cuts</dt>
          <dd>{stats.cutCount}</dd>
        </div>
        {settings.partialCuts !== 'off' && (
          <>
            <div>
              <dt>Stop cuts</dt>
              <dd className={partial.shortStops > 0 ? 'bad' : undefined}>{partial.stop}</dd>
            </div>
            <div>
              <dt>Plunge cuts</dt>
              <dd className={settings.partialCuts === 'stop' && partial.plunge > 0 ? 'bad' : undefined}>
                {partial.plunge}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>Pieces placed</dt>
          <dd>
            {stats.placedCount} / {stats.placedCount + stats.unplacedCount}
          </dd>
        </div>
        <div>
          <dt>Offcuts</dt>
          <dd>
            {usable.length}
            {usable.length > 0 && <small> · {(usableArea / 1e8).toFixed(2)} m²</small>}
          </dd>
        </div>
        <div>
          <dt>Layout</dt>
          <dd className={valid ? 'ok' : 'bad'}>{valid ? 'Valid' : `${issues.size} problem pieces`}</dd>
        </div>
      </dl>

      {!valid && (
        <p className="editor-banner error" role="alert">
          {issues.size} piece{issues.size > 1 ? 's' : ''} overlap{issues.size > 1 ? '' : 's'} another piece or
          leave{issues.size > 1 ? '' : 's'} the sheet (shown in red). Export is blocked until this is fixed.
        </p>
      )}
      {nonGuillotine.length > 0 &&
        (settings.partialCuts === 'off' ? (
          <div className="editor-banner warning" role="alert">
            <span>
              {nonGuillotine.length === 1
                ? `Sheet ${sheetNo(nonGuillotine[0])} can't`
                : `Sheets ${nonGuillotine.map(sheetNo).join(', ')} can't`}{' '}
              be cut with straight full-length (guillotine) cuts any more. Undo, move pieces back into line,
              or allow partial cuts.
            </span>
            {onSwitchPartialCuts && (
              <button type="button" onClick={onSwitchPartialCuts}>
                Switch to Stop cuts
              </button>
            )}
          </div>
        ) : (
          <p className={`editor-banner ${partialProblems.length > 0 ? 'warning' : 'info'}`} role="status">
            {nonGuillotine.length} sheet{nonGuillotine.length > 1 ? 's' : ''} need partial (stop or plunge)
            cuts: {partial.stop} stop, {partial.plunge} plunge.
            {partialProblems.map((m) => ` ${m}`).join('')}
          </p>
        ))}
      <p className="editor-notice" role="status" aria-live="polite">
        {notice ?? ' '}
      </p>

      <div className="editor-main">
        <div
          ref={canvasRef}
          className={`editor-canvas${boxMode || shiftHeld ? ' box-mode' : ''}`}
          onPointerDown={onCanvasPointerDown}
          onDoubleClick={onCanvasDoubleClick}
          onKeyDown={onCanvasKeyDown}
        >
          <div className="editor-sheets">
            {layout.sheets.map((sheet, i) => {
              const s = stats.sheets[i]
              const warn = settings.partialCuts === 'off' && nonGuillotine.includes(sheet.id)
              let preview: SheetPreview | null = null
              if (overSheet && overSheet.sheetId === sheet.id && drag)
                preview = {
                  valid: overSheet.valid,
                  rects: groupRects(drag.members, overSheet.at).map((r, j) => ({
                    ...r,
                    uid: drag.members[j].uid,
                    pieceId: drag.members[j].pieceId,
                  })),
                }
              return (
                <figure key={sheet.id} className="editor-card">
                  <figcaption>
                    <strong>
                      Sheet {i + 1} of {layout.sheets.length}
                    </strong>{' '}
                    · {formatMm(sheet.w)} × {formatMm(sheet.h)} · {pct(s.utilization)} · {s.cutCount} cuts
                    {warn && <span className="sheet-warn"> · not guillotine</span>}
                    {sheet.placements.length === 0 && (
                      <button type="button" className="link-button" onClick={() => st.removeSheet(sheet.id)}>
                        Remove empty sheet
                      </button>
                    )}
                  </figcaption>
                  <EditorSheet
                    sheet={sheet}
                    index={i}
                    scale={scale}
                    pieceById={pieceById}
                    styles={styles}
                    highlightKey={null}
                    selected={selectedSet}
                    issues={issues}
                    dragging={dragUids}
                    preview={preview}
                    box={box?.sheetId === sheet.id ? box.rect : null}
                    leftovers={s.leftovers}
                    edgeTrim={settings.edgeTrim}
                    warn={warn}
                    svgRef={svgRef}
                  />
                </figure>
              )
            })}
          </div>
        </div>

        <aside
          ref={trayRef}
          className={`editor-tray${drag?.over === 'tray' ? ' drop-target' : ''}`}
          aria-label="Legend and unplaced pieces"
        >
          <h3>Legend</h3>
          <table className="editor-legend">
            <thead>
              <tr>
                <th scope="col">Piece</th>
                <th scope="col">Size (mm)</th>
                <th scope="col">Placed</th>
              </tr>
            </thead>
            <tbody>
              {pieces.map((p) => {
                const style = styles.get(p.id)
                const placed = layout.sheets.reduce(
                  (n, sh) => n + sh.placements.filter((pl) => pl.pieceId === p.id).length,
                  0,
                )
                return (
                  <tr key={p.id} data-legend-piece={p.id}>
                    <td>
                      <span className="swatch" style={{ background: style?.color }} />
                      <b>{style?.letter}</b>
                      {p.label && <span className="legend-label"> {p.label}</span>}
                    </td>
                    <td>
                      {formatMm(p.w)} × {formatMm(p.h)}
                    </td>
                    <td className={placed < p.quantity ? 'legend-short' : undefined}>
                      {placed}/{p.quantity}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <h3>Unplaced ({layout.unplaced.length})</h3>
          {layout.unplaced.length === 0 ? (
            <p className="tray-empty">Drag a piece here (or press Delete) to take it off its sheet.</p>
          ) : (
            <ul>
              {[...unplacedGroups].map(([pieceId, uids]) => {
                const p = pieceById.get(pieceId)
                if (!p) return null
                const style = styles.get(pieceId)
                return (
                  <li
                    key={pieceId}
                    className="tray-item"
                    data-tray-piece={pieceId}
                    onPointerDown={(e) => onTrayPointerDown(e, uids[0], p)}
                    title="Drag onto a sheet"
                  >
                    <span className="swatch" style={{ background: style?.color }} />
                    <span className="tray-name">
                      {style?.letter} {formatMm(p.w)} × {formatMm(p.h)}
                      {p.label && ` ${p.label}`}
                    </span>
                    <span className="tray-count">× {uids.length}</span>
                    <button
                      type="button"
                      data-no-drag
                      onClick={() => st.autoPlace(uids[0])}
                      title="Put one in the first free spot"
                    >
                      Place
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {addable.length > 0 && (
            <div className="tray-add">
              <select
                value={addChoice}
                onChange={(e) => setAddStockId(e.target.value)}
                aria-label="Sheet size to add"
              >
                {addable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatMm(s.w)} × {formatMm(s.h)}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => addChoice && st.addSheet(addChoice)}>
                Add sheet
              </button>
            </div>
          )}
          <p className="tray-help">
            Drag to move · R or double-click rotates · Shift-click or Shift-drag selects several · Delete
            sends to this tray · arrows nudge 1 mm (Shift 10 mm) · L locks · drag empty space or Space+drag
            pans · Ctrl+wheel zooms
          </p>
        </aside>
      </div>

      {offSheetGhost && drag && (
        <div
          className={`drag-ghost${drag.over === 'tray' ? ' to-tray' : ''}`}
          style={{ left: drag.client.x - drag.grab.x * scale, top: drag.client.y - drag.grab.y * scale }}
          aria-hidden="true"
        >
          {drag.members.map((m) => (
            <div
              key={m.uid}
              style={{
                left: m.ox * scale,
                top: m.oy * scale,
                width: m.w * scale,
                height: m.h * scale,
                background: styles.get(m.pieceId)?.color,
              }}
            />
          ))}
        </div>
      )}
    </section>
  )
}
